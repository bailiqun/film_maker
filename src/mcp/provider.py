"""Provider-neutral interface and registry for asset engine implementations."""

from dataclasses import dataclass
from importlib import import_module
from types import ModuleType

from mcp.provider_config import IMAGE_PROVIDER_CONFIG


@dataclass(frozen=True)
class AssetProvider:
    """Modules that implement one complete asset provider contract."""

    name: str
    common: ModuleType
    image_generation: ModuleType
    video_generation: ModuleType

    @classmethod
    def load(cls, name: str) -> "AssetProvider":
        package = f"mcp.providers.{name}"
        modules = {
            capability: import_module(f"{package}.{capability}")
            for capability in (
                "common",
                "image_generation",
                "video_generation",
            )
        }
        provider = cls(name=name, **modules)
        provider.validate_contract()
        return provider

    def validate_contract(self) -> None:
        requirements = {
            "image_generation": (
                "IMAGE_MODELS",
                "IMAGE_MODEL_DESCRIPTION",
                "IMAGE_SIZE_DESCRIPTION",
                "generate_image",
                "generate_scene",
                "validate_image_request",
            ),
            "video_generation": (
                "VIDEO_MODELS",
                "VIDEO_MODEL_RESOLUTIONS",
                "VIDEO_RATIOS",
                "create_video",
                "get_video",
                "generate_video",
            ),
        }
        missing = [
            f"{capability}.{attribute}"
            for capability, attributes in requirements.items()
            for attribute in attributes
            if not hasattr(getattr(self, capability), attribute)
        ]
        if missing:
            raise RuntimeError(
                f"Provider {self.name!r} 未实现统一接口: "
                + ", ".join(missing)
            )


def get_asset_provider(name: str | None = None) -> AssetProvider:
    return AssetProvider.load(name or IMAGE_PROVIDER_CONFIG.name)


ACTIVE_ASSET_PROVIDER = get_asset_provider()
