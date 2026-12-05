from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints


Exclusion = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class RecallRequest(BaseModel):
    query: str = Field(max_length=2000)
    compact: bool = False


class StarRequest(BaseModel):
    starred: bool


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
