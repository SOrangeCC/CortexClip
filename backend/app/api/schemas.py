from typing import Annotated, Literal

from pydantic import BaseModel, Field, StrictBool, StringConstraints


Exclusion = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class RecallRequest(BaseModel):
    query: str = Field(max_length=2000)
    compact: bool = False


class ChatRecallRequest(BaseModel):
    query: str = Field(max_length=2000)
    events: list[dict] = Field(default_factory=list, max_length=200)


class StarRequest(BaseModel):
    starred: bool


class ReviewRequest(BaseModel):
    reviewed_at: int = Field(strict=True, ge=0)


class GlobalPrivacyShieldState(BaseModel):
    """Requested preference for future capture integration."""

    enabled: StrictBool


class RecordRequest(BaseModel):
    duration: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    interval: float = Field(default=3.0, gt=0, allow_inf_nan=False)
    exclude_processes: list[Exclusion] = Field(default_factory=list, max_length=32)
    exclude_window_titles: list[Exclusion] = Field(default_factory=list, max_length=32)
    enable_asr: bool = False


class DeleteRecentRequest(BaseModel):
    since_ms: int = Field(ge=0)


class HardwareDecayRequest(BaseModel):
    delta: Literal[-1, 1]


class HardwareSessionRequest(BaseModel):
    session_id: str | None = None


class PrivacyModeRequest(BaseModel):
    enabled: bool
    auto_start: bool = True
    stop_server_on_disable: bool = True
    model_path: str | None = Field(default=None, max_length=500)
    mmproj_path: str | None = Field(default=None, max_length=500)
    shield_presets: dict[str, bool] | None = None
    custom_apps: list[Exclusion] | None = Field(default=None, max_length=64)


class PrivacyShieldUpdateRequest(BaseModel):
    presets: dict[str, bool] | None = None
    custom_apps: list[Exclusion] | None = Field(default=None, max_length=64)


class PrivacyShieldCustomAppRequest(BaseModel):
    app: Exclusion
