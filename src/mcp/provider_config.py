import os
from dataclasses import dataclass


SUPPORTED_ASSET_PROVIDERS = {"volcengine", "beiyan"}
DEFAULT_ASSET_PROVIDER = "beiyan"


@dataclass(frozen=True)
class AssetProviderConfig:
    name: str
    variable: str

    @classmethod
    def from_environment(
        cls, variable: str, default: str = DEFAULT_ASSET_PROVIDER
    ) -> "AssetProviderConfig":
        raw = os.getenv(variable, default)
        name = raw.strip().lower()
        if name not in SUPPORTED_ASSET_PROVIDERS:
            supported = ", ".join(sorted(SUPPORTED_ASSET_PROVIDERS))
            raise RuntimeError(
                f"{variable} 配置无效: "
                f"{raw!r}，仅支持 {supported}"
            )
        return cls(name=name, variable=variable)

    def validate_credentials(self) -> None:
        if self.name == "volcengine":
            speech_route = self.variable in {
                "MOVIE_MCP_AUDIO_PROVIDER", "MOVIE_MCP_TTS_PROVIDER", "MOVIE_MCP_ASR_PROVIDER"
            }
            if speech_route and os.getenv("VOLC_SPEECH_API_KEY", "").strip():
                return
            if not os.getenv("ARK_API_KEY", "").strip():
                raise RuntimeError(
                    f"{self.variable}=volcengine 时必须配置 ARK_API_KEY"
                    + (" 或 VOLC_SPEECH_API_KEY" if speech_route else "")
                )
            return

        missing = [
            key
            for key in (
                "MIGU_BASE_URL",
                "MIGU_APP_ID",
                "MIGU_APP_SECRET",
                "MIGU_UID",
            )
            if not os.getenv(key, "").strip()
        ]
        if missing:
            raise RuntimeError(
                f"{self.variable}=beiyan 时缺少配置: "
                + ", ".join(missing)
            )


IMAGE_PROVIDER_CONFIG = AssetProviderConfig.from_environment(
    "MOVIE_MCP_IMAGE_PROVIDER", os.getenv("MOVIE_MCP_ASSET_PROVIDER", DEFAULT_ASSET_PROVIDER)
)
VIDEO_PROVIDER_CONFIG = AssetProviderConfig.from_environment("MOVIE_MCP_VIDEO_PROVIDER")
AUDIO_PROVIDER_CONFIG = AssetProviderConfig.from_environment("MOVIE_MCP_AUDIO_PROVIDER")
TTS_PROVIDER_CONFIG = AssetProviderConfig.from_environment("MOVIE_MCP_TTS_PROVIDER")
ASR_PROVIDER_CONFIG = AssetProviderConfig.from_environment("MOVIE_MCP_ASR_PROVIDER", "volcengine")

TOOL_PROVIDER_CONFIGS = {
    "gen_image": IMAGE_PROVIDER_CONFIG,
    "gen_video": VIDEO_PROVIDER_CONFIG,
    "gen_spritesheet": VIDEO_PROVIDER_CONFIG,
    "gen_audio": AUDIO_PROVIDER_CONFIG,
    "gen_tts": TTS_PROVIDER_CONFIG,
    "asr": ASR_PROVIDER_CONFIG,
}
