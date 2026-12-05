from pydantic import BaseModel, Field


class RecallRequest(BaseModel):
    query: str = Field(max_length=2000)


class StarRequest(BaseModel):
    starred: bool


class RecordRequest(BaseModel):
    duration: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    interval: float = Field(default=3.0, gt=0, allow_inf_nan=False)


class DeleteRecentRequest(BaseModel):
    since_ms: int = Field(ge=0)
