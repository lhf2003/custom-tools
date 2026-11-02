use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Sensor {
    pub id: String,
    pub label: String,
    pub value: Option<f64>,
    pub unit: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HardwareKind {
    Cpu,
    Gpu,
    Memory,
    Network,
    Storage,
    Motherboard,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Hardware {
    pub id: String,
    pub name: String,
    pub kind: HardwareKind,
    pub load_percent: Option<f64>,
    pub temperature_c: Option<f64>,
    pub sensors: Vec<Sensor>,
    pub cores: Vec<f64>,
}

/// One complete reading from the bundled hardware collector. Missing values stay null.
#[derive(Clone, Debug, Deserialize)]
pub struct HardwareSample {
    pub sampled_at_ms: u64,
    pub hardware: Vec<Hardware>,
    pub issues: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FpsSnapshot {
    pub status: String,
    pub process_id: Option<u32>,
    pub process_name: Option<String>,
    pub fps: Option<f64>,
    pub frame_time_ms: Option<f64>,
    pub message: Option<String>,
}

impl Default for FpsSnapshot {
    fn default() -> Self {
        Self {
            status: "stopped".into(),
            process_id: None,
            process_name: None,
            fps: None,
            frame_time_ms: None,
            message: Some("开启后采集应用提交帧率（Present FPS）".into()),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Snapshot {
    pub sampled_at_ms: u64,
    pub hardware: Vec<Hardware>,
    pub issues: Vec<String>,
    pub collector_status: String,
    pub fps: FpsSnapshot,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            sampled_at_ms: 0,
            hardware: Vec::new(),
            issues: Vec::new(),
            collector_status: "stopped".into(),
            fps: FpsSnapshot::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_sensor_values_survive_protocol_round_trip_as_null() {
        let sample: HardwareSample = serde_json::from_str(r#"{
            "sampled_at_ms": 1000,
            "hardware": [{ "id": "cpu/0", "name": "CPU", "kind": "cpu",
                "load_percent": null, "temperature_c": null, "cores": [],
                "sensors": [{ "id": "cpu/0/power", "label": "CPU Package", "value": null, "unit": "W" }]
            }], "issues": ["传感器未提供数据"]
        }"#).unwrap();
        assert!(sample.hardware[0].load_percent.is_none());
        let value = serde_json::to_value(&sample.hardware[0]).unwrap();
        assert!(value["temperature_c"].is_null());
        assert!(value["sensors"][0]["value"].is_null());
        assert_eq!(sample.issues, ["传感器未提供数据"]);
    }

    #[test]
    fn malformed_sensor_numbers_are_rejected_instead_of_becoming_zero() {
        assert!(serde_json::from_str::<HardwareSample>(r#"{
            "sampled_at_ms": 1, "hardware": [{ "id": "x", "name": "x", "kind": "gpu",
              "load_percent": "bad", "temperature_c": null, "cores": [], "sensors": [] }], "issues": []
        }"#).is_err());
    }
}
