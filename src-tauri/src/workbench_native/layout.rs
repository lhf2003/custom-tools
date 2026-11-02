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

pub fn quick_cards_rect(
    work: PixelRect,
    anchor: Option<PixelRect>,
    edge: Option<Edge>,
    scale: f64,
) -> PixelRect {
    let margin = (12.0 * scale).round() as i32;
    let width = ((860.0 * scale).round() as i32).min((work.width - margin * 2).max(1));
    let height = ((250.0 * scale).round() as i32).min((work.height - margin * 2).max(1));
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

/// 四格图标在源胶囊内的物理坐标。原生绘制与 WebView 接棒共用同一像素舍入。
pub fn resident_icon_layout(width: i32, height: i32, scale: f64) -> (i32, i32, i32) {
    let px = |value: f64| (value * scale).round() as i32;
    let size = px(15.0);
    let x = if width >= px(100.0) { px(13.0) } else { (width - size) / 2 };
    (x, (height - size) / 2, size)
}

/// Progress is always openness (capsule = 0, panel = 1), in either direction.
/// Width leads; both vertical edges follow p² so the taskbar edge lifts gently.
pub fn morph_rect(source: PixelRect, target: PixelRect, progress: f64) -> PixelRect {
    let progress = if progress.is_finite() {
        progress.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let interpolate = |from: i32, to: i32, amount: f64| {
        (f64::from(from) + (f64::from(to) - f64::from(from)) * amount).round() as i32
    };
    let vertical = progress * progress;
    let y = interpolate(source.y, target.y, vertical);
    PixelRect {
        x: interpolate(source.x, target.x, progress),
        y,
        width: interpolate(source.width, target.width, progress).max(1),
        height: (interpolate(source.bottom(), target.bottom(), vertical) - y).max(1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn width_leads_both_vertical_edges_between_exact_endpoints() {
        let source = PixelRect { x: -450, y: 1560, width: 413, height: 56 };
        let target = PixelRect { x: -1600, y: 1080, width: 1505, height: 438 };
        assert_eq!(morph_rect(source, target, 0.0), source);
        assert_eq!(morph_rect(source, target, 1.0), target);
        for step in 0..=100 {
            let progress = f64::from(step) / 100.0;
            let forward = morph_rect(source, target, progress);
            let width_ratio = f64::from(forward.width - source.width) / f64::from(target.width - source.width);
            let far_edge_ratio = f64::from(forward.y - source.y) / f64::from(target.y - source.y);
            let near_edge_ratio = f64::from(forward.bottom() - source.bottom()) / f64::from(target.bottom() - source.bottom());
            assert!((width_ratio - progress).abs() < 0.001);
            assert!((far_edge_ratio - progress * progress).abs() < 0.002);
            assert!((near_edge_ratio - progress * progress).abs() < 0.01);
            assert!(forward.width >= source.width && forward.width <= target.width);
            assert!(forward.height >= source.height && forward.height <= target.height);
        }
    }

    #[test]
    fn morph_bounds_follow_each_taskbar_edge_at_current_dpi() {
        for scale in [1.0_f64, 1.75, 2.0] {
            let px = |logical: f64| (logical * scale).round() as i32;
            for edge in [Edge::Top, Edge::Bottom] {
                let work = PixelRect { x: -px(1920.0), y: px(48.0), width: px(1920.0), height: px(1032.0) };
                let source = PixelRect { x: -px(300.0), y: if edge == Edge::Top { px(8.0) } else { px(1088.0) }, width: px(236.0), height: px(32.0) };
                let target = quick_cards_rect(work, Some(source), Some(edge), scale);
                let middle = morph_rect(source, target, 0.5);
                assert!(middle.x >= work.x && middle.right() <= work.right());
                assert!(middle.width > source.width && middle.height > source.height);
                match edge {
                    Edge::Top => assert!(middle.y > source.y && middle.y < target.y),
                    Edge::Bottom => assert!(middle.y < source.y && middle.y > target.y),
                }
            }
        }
    }

    #[test]
    fn morph_rejects_non_finite_and_clamps_out_of_range_progress() {
        let source = PixelRect { x: 10, y: 20, width: 36, height: 32 };
        let target = PixelRect { x: 0, y: 0, width: 860, height: 250 };
        assert_eq!(morph_rect(source, target, f64::NAN), source);
        assert_eq!(morph_rect(source, target, -1.0), source);
        assert_eq!(morph_rect(source, target, 2.0), target);
    }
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
        let top = quick_cards_rect(work, Some(anchor), Some(Edge::Top), 1.0);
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
        let bottom = quick_cards_rect(bottom_work, Some(bottom_anchor), Some(Edge::Bottom), 1.0);
        assert!(bottom.bottom() < bottom_anchor.y && bottom.bottom() <= bottom_work.bottom());
    }
    #[test]
    fn tiny_workarea_never_produces_negative_dimensions() {
        let result = quick_cards_rect(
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
                    let panel = quick_cards_rect(work, Some(resident), Some(edge), scale);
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
