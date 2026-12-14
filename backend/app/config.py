from pydantic_settings import BaseSettings
from cryptography.fernet import Fernet
from psycopg_pool import ConnectionPool
from psycopg.rows import dict_row


class Settings(BaseSettings):
    database_url: str
    redis_url: str = "redis://localhost:6379/0"
    encryption_key: str
    internal_token: str
    owner_email: str = "owner@studio.local"
    llm_hosts: str = "api.openai.com"


settings = Settings(_env_file=".env", _env_file_encoding="utf8")
cipher = Fernet(settings.encryption_key.encode())
pool = ConnectionPool(
    settings.database_url, open=False, kwargs={"row_factory": dict_row}
)
