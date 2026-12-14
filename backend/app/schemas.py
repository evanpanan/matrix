from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints, field_validator, model_validator

Platform = Literal["wechat_mp", "wechat_channels", "douyin", "xiaohongshu", "x", "youtube", "reddit"]
Scenario = Literal["copy", "vision", "review"]
AuthStatus = Literal["unconnected", "connected", "expired"]


def nonempty(limit: int) -> StringConstraints:
    return StringConstraints(strip_whitespace=True, min_length=1, max_length=limit, pattern=r"^[^\x00]+$")


DisplayName = Annotated[str, nonempty(80)]
Handle = Annotated[str, nonempty(100)]
Keywords = Annotated[list[Annotated[str, nonempty(40)]], Field(min_length=3, max_length=5)]
Audience = Annotated[str, nonempty(300)]
Prompt = Annotated[str, nonempty(4000)]
Benchmarks = Annotated[list[Annotated[str, nonempty(120)]], Field(max_length=20)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class AccountCreate(Input):
    platform: Platform
    display_name: DisplayName
    handle: Handle
    keywords: Keywords
    audience: Audience
    persona_prompt: Prompt
    benchmark_accounts: Benchmarks = Field(default_factory=list)

    @field_validator("keywords", "benchmark_accounts")
    @classmethod
    def unique_items(cls, items: list[str]) -> list[str]:
        if len({x.casefold() for x in items}) != len(items):
            raise ValueError("请删除重复项")
        return items


class AccountPatch(Input):
    platform: Platform | None = None
    display_name: DisplayName | None = None
    handle: Handle | None = None
    keywords: Keywords | None = None
    audience: Audience | None = None
    persona_prompt: Prompt | None = None
    benchmark_accounts: Benchmarks | None = None

    @model_validator(mode="after")
    def validate_changes(self) -> "AccountPatch":
        if not self.model_fields_set or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("请至少提交一个非空字段")
        for items in (self.keywords, self.benchmark_accounts):
            if items is not None:
                AccountCreate.unique_items(items)
        return self


class AccountOut(BaseModel):
    """Output follows database nullability, including empty legacy persona fields."""
    platform: Platform
    display_name: str
    handle: str
    keywords: list[str]
    audience: str
    persona_prompt: str
    benchmark_accounts: list[str]
    id: UUID
    auth_status: AuthStatus
    created_at: datetime
    updated_at: datetime


class LLMWrite(Input):
    base_url: Annotated[str, nonempty(512)]
    model: Annotated[str, nonempty(120)]
    api_key: SecretStr | None = None

    @field_validator("api_key")
    @classmethod
    def check_api_key(cls, key: SecretStr | None) -> SecretStr | None:
        if key is None:
            return None
        value = key.get_secret_value().strip()
        if not value:
            return None
        if not re.fullmatch(r"[!-~]{1,4096}", value):
            raise ValueError("API Key 格式错误")
        return SecretStr(value)


class LLMOut(BaseModel):
    scenario: Scenario
    base_url: str
    model: str
    has_api_key: bool
    updated_at: datetime


class ProbeResult(BaseModel):
    ok: bool
    latency_ms: int
    message: str


class PlatformCount(BaseModel):
    platform: Platform
    count: int


class RecentDraft(BaseModel):
    id: UUID
    title: str
    status: str
    updated_at: datetime


class UpcomingTask(BaseModel):
    id: UUID
    platform: Platform
    status: str
    scheduled_at: datetime | None


class DecisionItem(BaseModel):
    id: UUID
    kind: Literal["reconcile", "review", "handoff"]
    title: str
    platform: Platform
    timestamp: datetime


class Decisions(BaseModel):
    reconcile: int = Field(ge=0)
    review: int = Field(ge=0)
    handoff: int = Field(ge=0)
    items: list[DecisionItem]


class Overview(BaseModel):
    accounts_total: int
    llm_configs_total: int
    drafts_total: int
    queued_tasks_total: int
    platform_counts: list[PlatformCount]
    recent_drafts: list[RecentDraft]
    upcoming_tasks: list[UpcomingTask]
    decisions: Decisions
