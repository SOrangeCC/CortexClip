"""Local multimodal VLM indexing for CortexClip.

The public surface is :mod:`app.vlm.local_vlm` (the backends and the structured
:class:`~app.vlm.local_vlm.EpisodicSummary`) plus :mod:`app.vlm.indexer` (the
``memory.db`` bridge used by ``cortex-clip index-session``).
"""

from .local_vlm import (
    BACKEND_ENV_VAR,
    DEFAULT_ENDPOINT,
    ENDPOINT_ENV_VARS,
    EpisodicSummary,
    LocalVLM,
    LocalVLMBackend,
    MockVLMBackend,
    MODEL_ENV_VAR,
    OFFLINE_ENV_VALUES,
    OpenAICompatVLMBackend,
    TransformersVLMBackend,
    VLMBackend,
    VLMDeviceUnavailable,
    VLMError,
    VLMResponseError,
    VLMUnavailable,
    build_prompt,
    create_vlm_backend,
    describe_episodic_moment,
    enforce_offline_env,
    ensure_vlm_device_available,
    mock_episodic_summary,
    normalize_endpoint,
    parse_episodic_summary,
)
from .indexer import (
    EPISODIC_INDEX_TABLE,
    EpisodicIndexStore,
    IndexResult,
    index_session,
    read_episodic_index,
)

__all__ = [
    "BACKEND_ENV_VAR",
    "DEFAULT_ENDPOINT",
    "ENDPOINT_ENV_VARS",
    "EpisodicSummary",
    "LocalVLM",
    "LocalVLMBackend",
    "MockVLMBackend",
    "MODEL_ENV_VAR",
    "OFFLINE_ENV_VALUES",
    "OpenAICompatVLMBackend",
    "TransformersVLMBackend",
    "VLMBackend",
    "VLMDeviceUnavailable",
    "VLMError",
    "VLMResponseError",
    "VLMUnavailable",
    "build_prompt",
    "create_vlm_backend",
    "describe_episodic_moment",
    "enforce_offline_env",
    "ensure_vlm_device_available",
    "mock_episodic_summary",
    "normalize_endpoint",
    "parse_episodic_summary",
    "EPISODIC_INDEX_TABLE",
    "EpisodicIndexStore",
    "IndexResult",
    "index_session",
    "read_episodic_index",
]
