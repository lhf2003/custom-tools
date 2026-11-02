use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct PixelRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}
impl PixelRect {
    pub fn right(self) -> i32 {
        self.x + self.width
    }
    pub fn bottom(self) -> i32 {
        self.y + self.height
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Top,
    Bottom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Density {
    Full,
    Compact,
    Icon,
}

/// 仅在可证实空闲的横向区间中放置，不移动/覆盖系统按钮。
pub fn resident_rect(
    bar: PixelRect,
    occupied: &[PixelRect],
    scale: f64,
) -> Option<(PixelRect, Density)> {
    let gap = (8.0 * scale).round() as i32;
    let mut segments: Vec<(i32, i32)> = occupied
        .iter()
        .filter(|r| r.width > 0 && r.height > 0 && r.y < bar.bottom() && r.bottom() > bar.y)
        .map(|r| ((r.x - gap).max(bar.x), (r.right() + gap).min(bar.right())))
        .filter(|(left, right)| right > left)
        .collect();
    segments.sort_unstable();
    let mut free = Vec::new();
    let mut cursor = bar.x + gap;
    for (left, right) in segments {
        if left > cursor {
            free.push((cursor, left));
        }
        cursor = cursor.max(right);
    }
    if cursor < bar.right() - gap {
        free.push((cursor, bar.right() - gap));
    }
    let height = (32.0 * scale).round() as i32;
    if height > bar.height - (4.0 * scale).round() as i32 {
        return None;
    }
    for (logical_width, density) in [
        (236.0, Density::Full),
        (144.0, Density::Compact),
        (36.0, Density::Icon),
    ] {
        let width = (logical_width * scale).round() as i32;
        // 靠通知区一侧的空白优先；中心/靠左图标布局均由真实 occupied 决定。
        if let Some((_, right)) = free
            .iter()
            .rev()
            .find(|(left, right)| right - left >= width)
        {
            return Some((
                PixelRect {
                    x: right - width,
                    y: bar.y + (bar.height - height) / 2,
                    width,
                    height,
                },
                density,
            ));
        }
    }
    None
}

pub fn workbench_rect(
    work: PixelRect,
    anchor: Option<PixelRect>,
    edge: Option<Edge>,
    scale: f64,
) -> PixelRect {
    let margin = (12.0 * scale).round() as i32;
    let width = ((1040.0 * scale).round() as i32).min((work.width - margin * 2).max(1));
    let height = ((720.0 * scale).round() as i32).min((work.height - margin * 2).max(1));
    let x = anchor
        .map(|r| r.x + r.width / 2 - width / 2)
        .unwrap_or(work.x + (work.width - width) / 2);
    let y = match (anchor, edge) {
        (Some(r), Some(Edge::Top)) => r.bottom() + margin,
        (Some(r), Some(Edge::Bottom)) => r.y - height - margin,
        _ => work.y + (work.height - height) / 2,
    };
    let min_x = work.x + margin.min((work.width - width).max(0));
    let min_y = work.y + margin.min((work.height - height).max(0));
    PixelRect {
        x: x.clamp(min_x, (work.right() - width - margin).max(min_x)),
        y: y.clamp(min_y, (work.bottom() - height - margin).max(min_y)),
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uses_real_button_bounds_not_legacy_rebar_end() {
        let bar = PixelRect {
            x: 0,
            y: 2076,
            width: 3840,
            height: 84,
        };
        let occupied = [
            PixelRect {
                x: 0,
                y: 2076,
                width: 277,
                height: 84,
            },
            PixelRect {
                x: 1611,
                y: 2076,
                width: 618,
                height: 84,
            },
            PixelRect {
                x: 3280,
                y: 2076,
                width: 560,
                height: 84,
            },
        ];
        let (result, density) = resident_rect(bar, &occupied, 1.75).unwrap();
        assert_eq!(density, Density::Full);
        assert!(result.x >= 2229 && result.right() < 3280);
        assert_eq!(result.height, 56);
    }
    #[test]
    fn reduces_density_and_refuses_insufficient_space() {
        let bar = PixelRect {
            x: 0,
            y: 0,
            width: 200,
            height: 48,
        };
        let (r, d) = resident_rect(bar, &[], 1.0).unwrap();
        assert_eq!(d, Density::Compact);
        assert!(r.right() <= 192);
        let occupied = [PixelRect {
            x: 0,
            y: 0,
            width: 140,
            height: 48,
        }];
        assert_eq!(resident_rect(bar, &occupied, 1.0).unwrap().1, Density::Icon);
        let occupied = [PixelRect {
            x: 0,
            y: 0,
            width: 160,
            height: 48,
        }];
        assert!(resident_rect(bar, &occupied, 1.0).is_none());
    }
    #[test]
    fn merged_overlapping_ranges_do_not_create_false_gaps() {
        let bar = PixelRect {
            x: 0,
            y: 0,
            width: 400,
            height: 48,
        };
        let occupied = [
            PixelRect {
                x: 0,
                y: 0,
                width: 230,
                height: 48,
            },
            PixelRect {
                x: 100,
                y: 0,
                width: 300,
                height: 48,
            },
        ];
        assert!(resident_rect(bar, &occupied, 1.0).is_none());
    }
    #[test]
    fn panel_stays_in_negative_coordinate_monitor_and_changes_edge() {
        let work = PixelRect {
            x: -1920,
            y: 48,
            width: 1920,
            height: 1032,
        };
        let anchor = PixelRect {
            x: -160,
            y: 8,
            width: 144,
            height: 32,
        };
        let top = workbench_rect(work, Some(anchor), Some(Edge::Top), 1.0);
        assert!(top.x >= work.x && top.right() <= 0 && top.y >= work.y);
        let bottom_work = PixelRect {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1032,
        };
        let bottom_anchor = PixelRect {
            x: -160,
            y: 1040,
            width: 144,
            height: 32,
        };
        let bottom = workbench_rect(bottom_work, Some(bottom_anchor), Some(Edge::Bottom), 1.0);
        assert!(bottom.bottom() < bottom_anchor.y && bottom.bottom() <= bottom_work.bottom());
    }
    #[test]
    fn tiny_workarea_never_produces_negative_dimensions() {
        let result = workbench_rect(
            PixelRect {
                x: 0,
                y: 0,
                width: 10,
                height: 10,
            },
            None,
            None,
            2.0,
        );
        assert!(
            result.width > 0 && result.height > 0 && result.right() <= 10 && result.bottom() <= 10
        );
    }

    #[test]
    fn all_requested_edges_alignments_and_dpi_keep_system_controls_clear() {
        for scale in [1.0_f64, 1.75] {
            let px = |value: f64| (value * scale).round() as i32;
            let screen_height = px(1200.0);
            for edge in [Edge::Top, Edge::Bottom] {
                let bar = PixelRect {
                    x: 0,
                    y: if edge == Edge::Top {
                        0
                    } else {
                        screen_height - px(48.0)
                    },
                    width: px(2200.0),
                    height: px(48.0),
                };
                for centered in [false, true] {
                    let occupied = [
                        PixelRect {
                            x: 0,
                            y: bar.y,
                            width: px(160.0),
                            height: bar.height,
                        },
                        PixelRect {
                            x: px(if centered { 850.0 } else { 160.0 }),
                            y: bar.y,
                            width: px(600.0),
                            height: bar.height,
                        },
                        PixelRect {
                            x: px(1900.0),
                            y: bar.y,
                            width: px(300.0),
                            height: bar.height,
                        },
                    ];
                    let (resident, _) = resident_rect(bar, &occupied, scale).unwrap();
                    assert!(resident.x >= bar.x && resident.right() <= bar.right());
                    assert!(resident.y >= bar.y && resident.bottom() <= bar.bottom());
                    for control in occupied {
                        assert!(resident.right() <= control.x || resident.x >= control.right());
                    }
                    let work = PixelRect {
                        x: 0,
                        y: if edge == Edge::Top { bar.bottom() } else { 0 },
                        width: bar.width,
                        height: screen_height - bar.height,
                    };
                    let panel = workbench_rect(work, Some(resident), Some(edge), scale);
                    assert!(panel.x >= work.x && panel.right() <= work.right());
                    assert!(panel.y >= work.y && panel.bottom() <= work.bottom());
                    match edge {
                        Edge::Top => assert!(panel.y >= bar.bottom()),
                        Edge::Bottom => assert!(panel.bottom() <= bar.y),
                    }
                }
            }
        }
    }
}
