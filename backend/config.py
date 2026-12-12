import os
from pathlib import Path
from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")

LITELLM_BASE_URL = os.environ.get("LITELLM_BASE_URL", "https://litellm.vezilka.ai/v1").rstrip("/")
LITELLM_API_KEY = os.environ.get("LITELLM_API_KEY", "")
QWEN_MODEL = os.environ.get("QWEN_MODEL", "qwen4-13")

# Persistence rule: strictly inside ./.stack-data/ (mounted at /app/data in container)
_default_data = Path("/app/data") if Path("/app/data").exists() else (PROJECT_ROOT / ".stack-data")
DATA_DIR = Path(os.environ.get("DATA_DIR", str(_default_data)))
INVOICES_DIR = DATA_DIR / "invoices"
DB_PATH = DATA_DIR / "faktura.db"

PORT = int(os.environ.get("PORT", "8000"))

DATA_DIR.mkdir(parents=True, exist_ok=True)
INVOICES_DIR.mkdir(parents=True, exist_ok=True)
