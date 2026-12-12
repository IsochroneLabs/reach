import geopandas as gpd
import pandas as pd
import shapely

from reach_pipeline.stages.publish import with_names


def test_unnamed_destinations_get_their_type_label() -> None:
    dest = gpd.GeoDataFrame(
        {
            "destination_id": ["doctor:n1", "park:w1", "grocery:1"],
            "destination_type": ["doctor", "park", "grocery"],
            "name": ["", "Stadtpark", None],
        },
        geometry=[shapely.Point(0, 0)] * 3,
        crs="EPSG:25832",
    )
    types = pd.DataFrame(
        {
            "destination_type": ["doctor", "park", "grocery"],
            "label_en": ["Doctor", "Park", "Supermarket"],
        }
    )
    out = with_names(dest, types)
    assert out["name"].tolist() == ["Doctor", "Stadtpark", "Supermarket"]


def test_publish_loads_crawled_place_details_only_when_switched_on() -> None:
    """Notes N43: `place_media` is on in the repository config (since 12 Dec 2026); switched off,
    `publish` neither reads nor depends on snapshots under `data/places/`."""
    from pathlib import Path

    from reach_pipeline.config import load_config
    from reach_pipeline.stages.publish import media_enabled

    cfg = load_config(Path(__file__).resolve().parents[2] / "config" / "config.yaml")
    assert media_enabled(cfg) is True
    off = cfg.model_copy(
        update={"place_media": cfg.place_media.model_copy(update={"enabled": False})}
    )
    assert media_enabled(off) is False
    assert media_enabled(cfg.model_copy(update={"place_media": None})) is False
