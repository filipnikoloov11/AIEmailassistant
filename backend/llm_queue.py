import asyncio
import json
import logging
import re
from typing import Any, Callable, Coroutine

import httpx

from backend.config import LITELLM_API_KEY, LITELLM_BASE_URL, QWEN_MODEL

logger = logging.getLogger("faktura.llm_queue")


class PerModelFIFOQueue:
    """Strict in-process async FIFO queue per model name.

    Guarantees at most ONE in-flight HTTP request per model at any time,
    with retry + exponential backoff on 429 / 5xx / transient transport errors.
    """

    def __init__(self) -> None:
        self._queues: dict[str, asyncio.Queue] = {}
        self._workers: dict[str, asyncio.Task] = {}
        self._in_flight: dict[str, bool] = {}

    def _ensure_worker(self, model: str) -> asyncio.Queue:
        if model not in self._queues:
            q: asyncio.Queue = asyncio.Queue()
            self._queues[model] = q
            self._in_flight[model] = False
            self._workers[model] = asyncio.create_task(self._worker(model, q))
        return self._queues[model]

    async def _worker(self, model: str, q: asyncio.Queue) -> None:
        while True:
            coro_factory, fut = await q.get()
            self._in_flight[model] = True
            try:
                result = await self._run_with_backoff(model, coro_factory)
                if not fut.done():
                    fut.set_result(result)
            except Exception as exc:
                if not fut.done():
                    fut.set_exception(exc)
            finally:
                self._in_flight[model] = False
                q.task_done()

    async def _run_with_backoff(
        self,
        model: str,
        coro_factory: Callable[[], Coroutine[Any, Any, Any]],
        max_retries: int = 4,
    ) -> Any:
        delay = 1.5
        for attempt in range(max_retries + 1):
            try:
                return await coro_factory()
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                if status in (429, 500, 502, 503, 504) and attempt < max_retries:
                    logger.warning(
                        "Model %s returned HTTP %s (attempt %d/%d), retrying in %.1fs",
                        model,
                        status,
                        attempt + 1,
                        max_retries,
                        delay,
                    )
                    await asyncio.sleep(delay)
                    delay = min(delay * 2.0, 20.0)
                    continue
                raise
            except (httpx.TransportError, httpx.TimeoutException) as exc:
                if attempt < max_retries:
                    logger.warning(
                        "Model %s transport error %s (attempt %d/%d), retrying in %.1fs",
                        model,
                        type(exc).__name__,
                        attempt + 1,
                        max_retries,
                        delay,
                    )
                    await asyncio.sleep(delay)
                    delay = min(delay * 2.0, 20.0)
                    continue
                raise

    async def enqueue(
        self, model: str, coro_factory: Callable[[], Coroutine[Any, Any, Any]]
    ) -> Any:
        q = self._ensure_worker(model)
        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        await q.put((coro_factory, fut))
        return await fut

    def stats(self) -> dict[str, dict[str, Any]]:
        return {
            m: {"queued": q.qsize(), "in_flight": self._in_flight.get(m, False)}
            for m, q in self._queues.items()
        }


llm_queue = PerModelFIFOQueue()


def _headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {LITELLM_API_KEY}",
        "Content-Type": "application/json",
    }


async def verify_models() -> list[str]:
    if not LITELLM_API_KEY:
        return []
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(f"{LITELLM_BASE_URL}/models", headers=_headers())
        resp.raise_for_status()
        data = resp.json().get("data", [])
        return sorted([m.get("id", "") for m in data if m.get("id")])


async def call_paddleocr(data_url: str) -> str:
    """POST /v1/ocr with paddleocr-v8 using base64 image_url data URL."""
    payload = {
        "model": "paddleocr-v8",
        "document": {
            "type": "image_url",
            "image_url": data_url,
        },
    }

    async def _do() -> str:
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(
                f"{LITELLM_BASE_URL}/ocr", headers=_headers(), json=payload
            )
            resp.raise_for_status()
            body = resp.json()
            pages = body.get("pages", [])
            text = "\n\n".join(
                (p.get("markdown") or p.get("text") or "").strip() for p in pages
            ).strip()
            return text

    return await llm_queue.enqueue("paddleocr-v8", _do)


async def call_dots_mocr(data_url: str) -> str:
    """Fallback OCR via dots.mocr chat completions with base64 image_url."""
    payload = {
        "model": "dots.mocr",
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": (
                            "Transcribe all text from this Macedonian business invoice (faktura) "
                            "accurately, preserving Cyrillic/Latin characters, numbers, EDB/tax ID, "
                            "IBAN, line items, subtotal, DDV/VAT, and total."
                        ),
                    },
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            }
        ],
        "max_tokens": 4096,
    }

    async def _do() -> str:
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(
                f"{LITELLM_BASE_URL}/chat/completions", headers=_headers(), json=payload
            )
            resp.raise_for_status()
            body = resp.json()
            return (body["choices"][0]["message"].get("content") or "").strip()

    return await llm_queue.enqueue("dots.mocr", _do)


def strip_think_tags(text: str) -> str:
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL)
    text = re.sub(r"<think>.*$", "", text, flags=re.DOTALL)
    return text.strip()


def extract_json_object(text: str) -> dict[str, Any]:
    cleaned = strip_think_tags(text)
    # Try fenced json block first
    m = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, flags=re.DOTALL)
    if m:
        return json.loads(m.group(1))
    # Try outermost braces
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        return json.loads(cleaned[start : end + 1])
    return json.loads(cleaned)


async def call_qwen(
    messages: list[dict[str, Any]],
    temperature: float = 0.1,
    max_tokens: int = 32768,
) -> str:
    """Call team's designated qwen4-N model with max_tokens >= 32768."""
    effective_max = max(max_tokens, 32768)
    payload = {
        "model": QWEN_MODEL,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": effective_max,
    }

    async def _do() -> str:
        async with httpx.AsyncClient(timeout=180.0) as client:
            resp = await client.post(
                f"{LITELLM_BASE_URL}/chat/completions", headers=_headers(), json=payload
            )
            resp.raise_for_status()
            body = resp.json()
            msg = body["choices"][0]["message"]
            content = (msg.get("content") or "").strip()
            return strip_think_tags(content)

    return await llm_queue.enqueue(QWEN_MODEL, _do)


async def call_gliner_ner(text: str) -> list[dict[str, Any]]:
    """Tag personal-data entities via gliner-ner."""
    if not text.strip():
        return []
    payload = {
        "model": "gliner-ner",
        "messages": [{"role": "user", "content": text[:3000]}],
    }

    async def _do() -> list[dict[str, Any]]:
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(
                f"{LITELLM_BASE_URL}/chat/completions", headers=_headers(), json=payload
            )
            resp.raise_for_status()
            body = resp.json()
            content = (body["choices"][0]["message"].get("content") or "").strip()
            parsed = extract_json_object(content)
            return parsed.get("entities", []) if isinstance(parsed, dict) else []

    return await llm_queue.enqueue("gliner-ner", _do)


async def call_clef(
    sender_name: str,
    sender_email: str,
    subject: str,
    body: str,
) -> dict[str, Any]:
    """Call VEZILKA's System-1 decision model (clef) via POST /v1/systemone.

    Returns calibrated safety_score (1-10), category, confidence, and raw probabilities.
    """
    state_text = (
        f"From: {sender_name} <{sender_email}>\n"
        f"Subject: {subject}\n"
        f"Body:\n{(body or '')[:6000]}"
    )
    payload = {
        "model": "clef",
        "state": state_text,
        "questions": {
            "safety_score": {
                "type": "score",
                "criteria": [
                    "Critical phishing, spoofed sender domain, credential theft, malware/IP link, or payment fraud",
                    "Suspicious urgency, unverified sender, or anomalies requiring human verification",
                    "Legitimate, normal, trustworthy email with no phishing or scam indicators",
                ],
            },
            "category": {
                "type": "choice",
                "criteria": {
                    "Phishing": "Impersonation, credential harvesting, fake login or malicious link",
                    "Scam": "Fraudulent payment request, IBAN swap, fake penalty, or prize scam",
                    "Suspicious": "Unverified sender or unusual urgency needing review",
                    "Legitimate": "Normal, trustworthy transactional, personal, or business email",
                },
            },
        },
    }

    async def _do() -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(
                f"{LITELLM_BASE_URL}/systemone", headers=_headers(), json=payload
            )
            resp.raise_for_status()
            data = resp.json()
            answers = data.get("answers", {})
            sc_ans = answers.get("safety_score", {})
            cat_ans = answers.get("category", {})
            raw_float = float(sc_ans.get("score", 0.5))
            # Map [0.0, len(criteria)-1] = [0.0, 2.0] -> integer [1, 9] (never claim 10/10 certainty)
            mapped_score = max(1, min(9, int(round(1 + (raw_float / 2.0) * 8))))
            return {
                "score": mapped_score,
                "raw_score": round(raw_float, 4),
                "score_confidence": round(float(sc_ans.get("confidence", 0.0)), 4),
                "category": str(cat_ans.get("choice") or "Suspicious"),
                "category_confidence": round(float(cat_ans.get("confidence", 0.0)), 4),
                "probabilities": cat_ans.get("probabilities", {}),
            }

    return await llm_queue.enqueue("clef", _do)
