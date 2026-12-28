from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=Path(__file__).parent.parent / ".env", extra="ignore")

    database_url: str
    database_url_direct: str | None = None
    app_passcode: str = Field(min_length=12)  # the invite code needed to create an account
    max_users: int = 5
    keys_secret: SecretStr = SecretStr("")  # encrypts each person's broker keys; 32+ characters
    app_env: str = "production"  # safe default: secure cookies unless told otherwise
    allowed_origins: str = "http://localhost:3000,https://localhost"

    @property
    def origins(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def is_local(self) -> bool:
        return self.app_env == "local"


def driver_url(url: str) -> str:
    """Neon gives postgresql://; SQLAlchemy needs the psycopg 3 driver named."""
    for prefix in ("postgresql://", "postgres://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


settings = Settings()
