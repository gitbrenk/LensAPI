from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


ROOT_ENV_FILE = Path(__file__).resolve().parents[3] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT_ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    lens_client_id: str = ""
    lens_client_secret: SecretStr = SecretStr("")
    lens_tenant_id: str = ""
    openrouter_api_key: SecretStr = SecretStr("")

    @property
    def lens_configured(self) -> bool:
        return bool(
            self.lens_client_id.strip()
            and self.lens_client_secret.get_secret_value().strip()
        )

    @property
    def tenant_configured(self) -> bool:
        return bool(self.lens_tenant_id.strip())

    @property
    def ready(self) -> bool:
        return self.lens_configured and self.tenant_configured
