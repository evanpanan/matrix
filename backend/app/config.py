"""Single-operator settings. Never derive a tenant ID from an incoming header."""
from __future__ import annotations

import re
from uuid import UUID

from cryptography.fernet import Fernet
from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

HOSTNAME = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", hide_input_in_errors=True
    )

    database_url: SecretStr
    app_user_id: UUID = UUID("00000000-0000-4000-8000-000000000001")
    app_api_token: SecretStr
    llm_encryption_key: SecretStr
    llm_allowed_hosts: str = "api.openai.com"

    @field_validator("app_api_token")
    @classmethod
    def require_token(cls, token: SecretStr) -> SecretStr:
        if not re.fullmatch(r"[!-~]{32,256}", token.get_secret_value()):
            raise ValueError("APP_API_TOKEN must be 32–256 visible ASCII characters")
        return token

    @field_validator("database_url")
    @classmethod
    def require_database_url(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().startswith(("postgresql://", "postgres://")):
            raise ValueError("DATABASE_URL must be a PostgreSQL URI")
        return value

    @field_validator("llm_encryption_key")
    @classmethod
    def require_fernet_key(cls, key: SecretStr) -> SecretStr:
        Fernet(key.get_secret_value())
        return key

    @field_validator("llm_allowed_hosts")
    @classmethod
    def normalize_allowlist(cls, value: str) -> str:
        hosts = [item.strip().lower() for item in value.split(",")]
        if any(not HOSTNAME.fullmatch(host) for host in hosts):
            raise ValueError("LLM_ALLOWED_HOSTS must be a list of exact DNS names")
        return ",".join(dict.fromkeys(hosts))

    @property
    def allowed_hosts(self) -> frozenset[str]:
        return frozenset(self.llm_allowed_hosts.split(","))
