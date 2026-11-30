"""Place details from a third-party source for the app's POI cards (notes N31).

The destinations come from OSM; the photos, the rating and the opening hours come from
Google Maps, crawled offline (`python -m reach_pipeline.places.crawl`) and published with the
run. The data is Google's, not ours: the crawl stays local to the demo until the team has a
permission or a licensed API key (notes N31).
"""
