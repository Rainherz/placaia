//! Peruvian reinforcing bars: nominal diameter (cm) and area (cm²) by inch designation.

pub const BARS: [(&str, f64, f64); 6] = [
    ("3/8\"", 0.95, 0.71),
    ("1/2\"", 1.27, 1.29),
    ("5/8\"", 1.59, 1.99),
    ("3/4\"", 1.91, 2.84),
    ("1\"", 2.54, 5.10),
    ("1 3/8\"", 3.58, 10.06),
];

pub fn diameter(designation: &str) -> Option<f64> {
    BARS.iter().find(|b| b.0 == designation).map(|b| b.1)
}

pub fn area(designation: &str) -> Option<f64> {
    BARS.iter().find(|b| b.0 == designation).map(|b| b.2)
}
