//! 可中断的原生几何动画。时间来自单调时钟，重定向始终从当前矩形与进度继续。
use super::{layout, Edge, PixelRect};
use serde::Serialize;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Phase {
    Closed,
    Opening,
    Open,
    Closing,
}

#[derive(Clone, Debug, Serialize)]
pub struct MotionPayload {
    pub(super) phase: Phase,
    pub progress: f64,
    pub target: u8,
    pub duration_ms: f64,
    pub revision: u64,
    pub edge: Edge,
    pub width: f64,
    pub height: f64,
    pub source_width: f64,
    pub source_height: f64,
    pub source_icon_x: f64,
    pub source_icon_y: f64,
    pub scale_factor: f64,
    pub caption: String,
    pub reduced_motion: bool,
}

#[derive(Clone, Copy)]
pub(super) struct Sample {
    pub progress: f64,
    pub rect: PixelRect,
    pub finished: bool,
}

/// Progress and velocity use openness per millisecond. A reversal first brakes
/// in its existing direction, then returns from rest along the same geometry.
struct Travel {
    from: f64,
    target: f64,
    velocity: f64,
    brake_ms: f64,
    turn: f64,
    move_ms: f64,
    slope: f64,
}

impl Travel {
    fn still(progress: f64) -> Self {
        Self {
            from: progress,
            target: progress,
            velocity: 0.0,
            brake_ms: 0.0,
            turn: progress,
            move_ms: 0.0,
            slope: 0.0,
        }
    }

    fn towards(from: f64, velocity: f64, target: f64, in_flight: bool) -> Self {
        let distance = target - from;
        let base = if target == 1.0 { 240.0 } else { 200.0 };
        let mut brake_ms = 0.0;
        if in_flight && velocity * distance < 0.0 {
            let room = if velocity > 0.0 { 1.0 - from } else { from };
            let drift = 0.02_f64.min(room).min(distance.abs());
            brake_ms = (2.0 * drift / velocity.abs()).min(24.0);
        }
        let turn = (from + velocity * brake_ms * 0.5).clamp(0.0, 1.0);
        let mut move_ms = (base * (target - turn).abs()).min(base - brake_ms);
        let slope = if !in_flight {
            3.0 // Hermite with slope 3 is exactly cubic ease-out.
        } else if velocity * distance > 0.0 {
            // Another click during braking can restore the original direction.
            // Limit travel time, not velocity, to keep this Hermite leg monotone.
            move_ms = move_ms.min(3.0 * distance.abs() / velocity.abs());
            (velocity * move_ms / distance).clamp(0.0, 3.0)
        } else {
            0.0 // Smoothstep starts from rest at the end of the brake.
        };
        Self {
            from,
            target,
            velocity,
            brake_ms,
            turn,
            move_ms,
            slope,
        }
    }

    fn duration_ms(&self) -> f64 {
        self.brake_ms + self.move_ms
    }

    fn sample(&self, ms: f64) -> (f64, f64) {
        if ms >= self.duration_ms() {
            return (self.target, 0.0);
        }
        if ms < self.brake_ms {
            let t = ms / self.brake_ms;
            return (
                self.from + self.velocity * ms * (1.0 - 0.5 * t),
                self.velocity * (1.0 - t),
            );
        }
        let t = (ms - self.brake_ms) / self.move_ms;
        let s = self.slope;
        let distance = self.target - self.turn;
        let amount = t * (s + t * (3.0 - 2.0 * s + t * (s - 2.0)));
        let derivative = (1.0 - t) * (s + 3.0 * (2.0 - s) * t);
        (
            (self.turn + distance * amount).clamp(0.0, 1.0),
            distance * derivative / self.move_ms,
        )
    }
}

/// Only a placement change needs a screen-space offset. Fade it by the original
/// deadline while the underlying progress and velocity continue uninterrupted.
struct PlacementOffset {
    delta: [i32; 4],
    started: Instant,
    duration_ms: f64,
}

impl PlacementOffset {
    fn apply(&self, rect: PixelRect, now: Instant) -> PixelRect {
        let elapsed = now.saturating_duration_since(self.started).as_secs_f64() * 1000.0;
        let left = (1.0 - elapsed / self.duration_ms).clamp(0.0, 1.0);
        let [x, y, w, h] = self
            .delta
            .map(|v| (f64::from(v) * left * left).round() as i32);
        PixelRect {
            x: rect.x + x,
            y: rect.y + y,
            width: (rect.width + w).max(1),
            height: (rect.height + h).max(1),
        }
    }
}

pub(super) struct Motion {
    pub phase: Phase,
    pub source: PixelRect,
    pub destination: PixelRect,
    pub edge: Edge,
    pub scale: f64,
    client_size: (i32, i32),
    pub reduced: bool,
    pub revision: u64,
    travel: Travel,
    placement_offset: Option<PlacementOffset>,
    started: Instant,
}

impl Motion {
    pub fn new() -> Self {
        let rect = PixelRect {
            x: 0,
            y: 0,
            width: 236,
            height: 32,
        };
        Self {
            phase: Phase::Closed,
            source: rect,
            destination: PixelRect {
                width: 860,
                height: 250,
                ..rect
            },
            edge: Edge::Bottom,
            scale: 1.0,
            client_size: (860, 250),
            reduced: false,
            revision: 0,
            travel: Travel::still(0.0),
            placement_offset: None,
            started: Instant::now(),
        }
    }

    pub fn active(&self) -> bool {
        matches!(self.phase, Phase::Opening | Phase::Closing)
    }

    fn elapsed_ms(&self, now: Instant) -> f64 {
        now.saturating_duration_since(self.started).as_secs_f64() * 1000.0
    }

    fn remaining_ms(&self, now: Instant) -> f64 {
        (self.travel.duration_ms() - self.elapsed_ms(now)).max(0.0)
    }

    pub fn sample(&self, now: Instant) -> Sample {
        let ms = self.elapsed_ms(now);
        let (progress, _) = self.travel.sample(ms);
        let rect = layout::morph_rect(self.source, self.destination, progress);
        Sample {
            progress,
            rect: self
                .placement_offset
                .as_ref()
                .map_or(rect, |offset| offset.apply(rect, now)),
            finished: ms >= self.travel.duration_ms(),
        }
    }

    fn preserve_rect(&mut self, displayed: Sample, now: Instant) {
        let next = layout::morph_rect(self.source, self.destination, displayed.progress);
        let prev = displayed.rect;
        let delta = [
            prev.x - next.x,
            prev.y - next.y,
            prev.width - next.width,
            prev.height - next.height,
        ];
        let duration_ms = self.remaining_ms(now);
        self.placement_offset = (delta != [0; 4] && duration_ms > 0.0).then_some(PlacementOffset {
            delta,
            started: now,
            duration_ms,
        });
    }

    pub fn retarget(&mut self, open: bool, now: Instant) -> bool {
        let target = if open { 1.0 } else { 0.0 };
        if self.travel.target == target {
            return false;
        }
        let sample = self.sample(now);
        let (_, velocity) = self.travel.sample(self.elapsed_ms(now));
        self.travel = if self.reduced {
            Travel::still(target)
        } else {
            Travel::towards(
                sample.progress,
                velocity,
                target,
                self.active() && !sample.finished,
            )
        };
        self.started = now;
        self.preserve_rect(sample, now);
        self.phase = if open { Phase::Opening } else { Phase::Closing };
        self.revision += 1;
        true
    }

    pub fn relocate(
        &mut self,
        source: PixelRect,
        destination: PixelRect,
        edge: Edge,
        scale: f64,
        client_size: (i32, i32),
        now: Instant,
    ) -> bool {
        if self.source == source
            && self.destination == destination
            && self.edge == edge
            && self.scale == scale
            && self.client_size == client_size
        {
            return false;
        }
        let sample = self.sample(now);
        let moved = self.source != source || self.destination != destination;
        self.source = source;
        self.destination = destination;
        self.edge = edge;
        self.scale = scale;
        self.client_size = client_size;
        if moved {
            self.preserve_rect(sample, now);
        }
        self.revision += 1;
        true
    }

    pub fn set_reduced(&mut self, reduced: bool, now: Instant) -> bool {
        if self.reduced == reduced {
            return false;
        }
        self.reduced = reduced;
        if reduced && self.active() {
            self.travel = Travel::still(self.travel.target);
            self.placement_offset = None;
            self.started = now;
        }
        self.revision += 1;
        true
    }

    pub fn finish(&mut self) {
        self.travel = Travel::still(self.travel.target);
        self.placement_offset = None;
        self.phase = if self.travel.target == 1.0 {
            Phase::Open
        } else {
            Phase::Closed
        };
    }

    pub fn payload(&self, now: Instant, caption: &str) -> MotionPayload {
        // Tao's undecorated shadow has equal left/right/bottom frame thickness.
        let horizontal = self.destination.width - self.client_size.0;
        let vertical = self.destination.height - self.client_size.1;
        let left = horizontal / 2;
        let top = vertical - left;
        let (icon_x, icon_y, icon_size) =
            layout::resident_icon_layout(self.source.width, self.source.height, self.scale);
        let center = 0.5 * f64::from(icon_size);
        MotionPayload {
            phase: self.phase,
            progress: self.sample(now).progress,
            target: self.travel.target as u8,
            duration_ms: self.remaining_ms(now),
            revision: self.revision,
            edge: self.edge,
            width: self.client_size.0 as f64 / self.scale,
            height: self.client_size.1 as f64 / self.scale,
            source_width: f64::from((self.source.width - horizontal).max(1)) / self.scale,
            source_height: f64::from((self.source.height - vertical).max(1)) / self.scale,
            source_icon_x: (f64::from(icon_x - left) + center) / self.scale,
            source_icon_y: (f64::from(icon_y - top) + center) / self.scale,
            scale_factor: self.scale,
            caption: caption.into(),
            reduced_motion: self.reduced,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    #[test]
    fn reversing_does_not_jump_or_restart_a_full_duration() {
        let now = Instant::now();
        let mut m = Motion::new();
        m.retarget(true, now);
        let at = now + Duration::from_millis(80);
        let before = m.sample(at);
        assert!(before.progress > 0.0 && before.progress < 1.0);
        m.retarget(false, at);
        let after = m.sample(at);
        assert_eq!(before.rect, after.rect);
        assert_eq!(before.progress, after.progress);
        assert!(m.travel.duration_ms() < 200.0);
        assert!(m.travel.brake_ms > 0.0 && m.travel.brake_ms <= 24.0);
        let (turn, stopped) = m.travel.sample(m.travel.brake_ms);
        assert!(turn > before.progress && turn <= before.progress + 0.020_001);
        assert_eq!(stopped, 0.0);
        assert!(m.travel.sample(m.travel.brake_ms + 1.0).1 < 0.0);
        assert_eq!(m.sample(at + Duration::from_millis(200)).progress, 0.0);
    }

    #[test]
    fn clicking_again_during_braking_keeps_position_and_velocity() {
        let now = Instant::now();
        let mut m = Motion::new();
        m.retarget(true, now);
        let reverse = now + Duration::from_millis(80);
        let (_, forward_speed) = m.travel.sample(80.0);
        m.retarget(false, reverse);
        assert_eq!(m.travel.sample(0.0).1, forward_speed);
        let again = reverse + Duration::from_millis(2);
        let prev = m.sample(again);
        let (_, speed) = m.travel.sample(2.0);
        assert!(speed > 0.0 && speed < forward_speed);
        m.retarget(true, again);
        assert_eq!(m.sample(again).rect, prev.rect);
        assert_eq!(m.sample(again).progress, prev.progress);
        assert!((m.travel.sample(0.0).1 - speed).abs() < 1e-12);
        let mut last = prev.progress;
        for ms in 0..=240 {
            let (p, v) = m.travel.sample(f64::from(ms));
            assert!(p >= last && p <= 1.0 && v >= 0.0);
            last = p;
        }
        assert_eq!(last, 1.0);
    }

    #[test]
    fn reversal_near_boundary_brakes_within_available_space() {
        let path = Travel::towards(0.999, 0.01, 0.0, true);
        assert!(path.brake_ms < 0.21);
        assert!((path.sample(path.brake_ms).0 - 1.0).abs() < 1e-12);
        assert!(path.duration_ms() <= 200.0);
        let tiny = Travel::towards(0.0001, 0.01, 0.0, true);
        assert!(tiny.duration_ms() < 1.0);
    }

    #[test]
    fn source_client_and_shared_icon_use_the_same_shadow_insets() {
        let mut m = Motion::new();
        let now = Instant::now();
        m.relocate(m.source, m.destination, Edge::Bottom, 1.0, (846, 242), now);
        let payload = m.payload(now, "");
        assert_eq!((payload.source_width, payload.source_height), (222.0, 24.0));
        assert_eq!((payload.source_icon_x, payload.source_icon_y), (13.5, 14.5));
        let narrow = PixelRect {
            width: 36,
            ..m.source
        };
        m.relocate(narrow, m.destination, Edge::Bottom, 1.0, (846, 242), now);
        assert_eq!(m.payload(now, "").source_icon_x, 10.5);
    }
    #[test]
    fn geometry_changes_keep_current_frame_and_remaining_time() {
        let now = Instant::now();
        let mut m = Motion::new();
        m.retarget(true, now);
        let at = now + Duration::from_millis(90);
        let before = m.sample(at);
        let target = PixelRect {
            x: -1400,
            y: 50,
            width: 1505,
            height: 438,
        };
        m.relocate(m.source, target, Edge::Top, 1.75, (1481, 424), at);
        assert_eq!(before.rect, m.sample(at).rect);
        assert_eq!(m.sample(now + Duration::from_millis(240)).rect, target);
        let payload = m.payload(at, "快速卡片");
        assert_eq!(payload.width, 1481.0 / 1.75);
        assert_eq!(payload.height, 424.0 / 1.75);
    }
    #[test]
    fn duplicate_target_is_idempotent_and_reduced_motion_completes() {
        let now = Instant::now();
        let mut m = Motion::new();
        assert!(m.retarget(true, now));
        let revision = m.revision;
        assert!(!m.retarget(true, now + Duration::from_millis(20)));
        assert_eq!(m.revision, revision);
        m.set_reduced(true, now + Duration::from_millis(30));
        assert!(m.sample(now + Duration::from_millis(30)).finished);
        m.finish();
        assert_eq!(m.phase, Phase::Open);
    }

    #[test]
    fn client_size_change_keeps_motion_deadline_and_fixed_canvas() {
        let now = Instant::now();
        let mut m = Motion::new();
        m.retarget(true, now);
        let at = now + Duration::from_millis(60);
        let before = m.sample(at);
        assert!(m.relocate(m.source, m.destination, m.edge, 1.0, (846, 242), at));
        assert_eq!(m.phase, Phase::Opening);
        assert_eq!(m.sample(at).rect, before.rect);
        assert_eq!(m.sample(at).progress, before.progress);
        assert_eq!(m.payload(at, "快速卡片").width, 846.0);
        assert_eq!(m.payload(at, "快速卡片").height, 242.0);
        assert_eq!(
            m.payload(at + Duration::from_millis(90), "快速卡片").width,
            846.0
        );
        assert_eq!(
            m.sample(now + Duration::from_millis(240)).rect,
            m.destination
        );
        m.finish();
        let open_rect = m.sample(now + Duration::from_millis(250)).rect;
        m.relocate(
            m.source,
            m.destination,
            m.edge,
            1.75,
            (836, 236),
            now + Duration::from_millis(250),
        );
        assert_eq!(m.phase, Phase::Open);
        assert_eq!(m.sample(now + Duration::from_millis(250)).rect, open_rect);
        assert_eq!(m.payload(now, "快速卡片").width, 836.0 / 1.75);
        assert_eq!(m.payload(now, "快速卡片").height, 236.0 / 1.75);
    }
}
