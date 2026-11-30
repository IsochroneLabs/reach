"""Place details of Google Maps for the destinations of a run, as a local preview (notes N36).

The destinations come from OSM; the photos, the rating and the opening hours come from
Google Maps, crawled offline (`python -m reach_pipeline.places.crawl`) into `data/places/` and
shown by `python -m reach_pipeline.places.preview`. The data is Google's, not ours: it stays
on the computer that ran the crawl and is not published (notes N33, N36).
"""
