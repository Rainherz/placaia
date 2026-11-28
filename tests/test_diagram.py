"""P-M diagrams drawn from the engine curve and the section's embedded ETABS rows."""

from placaia import diagram


def test_demand_points_flip_p_to_compression_positive_and_mirror_the_moment():
    pts = diagram.demand_points([{"p": -169.0, "m3": 11.3, "story": "N1", "combo": "Comb1", "location": "Top"}])
    assert [(p["pu"], p["mu"], p["sign"]) for p in pts] == [(169.0, 11.3, "as_exported"), (169.0, -11.3, "inverted")]


def test_svg_has_both_curves_and_one_marker_per_point():
    curve = {"design": [[0, 100], [50, 40], [0, -30], [-50, 40]], "nominal": [[0, 140], [70, 50], [0, -40], [-70, 50]]}
    pts = diagram.demand_points([{"p": -60, "m3": 20, "story": "N1", "combo": "C", "location": "Bottom"}])
    out = diagram.svg(curve, pts, "P-1 (N1)")
    assert out.startswith("<svg") and out.count("<path") == 2 and out.count("<circle") == 2 + 2  # points + legend
    assert "P-1 (N1)" in out
