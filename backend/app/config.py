from cryptography.fernet import Fernet
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = Field(
        validation_alias=AliasChoices("DATABASE_URL", "POSTGRES_URL")
    )
    redis_url: str = "redis://localhost:6379/0"
    encryption_key: str
    internal_token: str
    owner_email: str = "owner@studio.local"
    llm_hosts: str = "api.openai.com,api.moonshot.cn,api.deepseek.com"


settings = Settings(_env_file=".env", _env_file_encoding="utf8")
cipher = Fernet(settings.encryption_key.encode())
pool = ConnectionPool(
    settings.database_url,
    open=False,
    min_size=1,
    max_size=4,
    kwargs={"row_factory": dict_row, "prepare_threshold": None},
)
