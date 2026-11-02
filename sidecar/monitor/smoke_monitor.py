"""Exercise the real helper: NDJSON frames, real memory, rate warmup, quit and EOF."""
import argparse
import json
import math
import os
import queue
import subprocess
import threading
from pathlib import Path


def start(exe):
    process = subprocess.Popen(
        [exe], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW,
    )
    frames = queue.Queue()
    errors = []

    def read_frames():
        for line in process.stdout:
            try:
                frames.put(json.loads(line))
            except Exception as error:
                frames.put(error)

    def read_errors():
        for line in process.stderr:
            errors.append(line.rstrip())

    threading.Thread(target=read_frames, daemon=True).start()
    threading.Thread(target=read_errors, daemon=True).start()
    return process, frames, errors


def check_frame(frame):
    assert isinstance(frame, dict), repr(frame)
    assert isinstance(frame["sampled_at_ms"], int)
    assert isinstance(frame["issues"], list)
    assert all(isinstance(issue, str) for issue in frame["issues"])
    devices = frame["hardware"]
    assert len({device["id"] for device in devices}) == len(devices)
    for device in devices:
        assert device["kind"] in {"cpu", "gpu", "memory", "network", "storage", "motherboard"}
        assert device["name"] and device["id"]
        load = device["load_percent"]
        assert load is None or math.isfinite(load) and 0 <= load <= 100
        assert all(math.isfinite(core) and 0 <= core <= 100 for core in device["cores"])
        for sensor in device["sensors"]:
            assert isinstance(sensor["unit"], str)
            assert sensor["value"] is None or math.isfinite(sensor["value"])
            if device["kind"] == "cpu" and any("PawnIO" in issue for issue in frame["issues"]):
                if sensor["unit"] in {"W", "MHz", "°C", "V", "A"}:
                    assert sensor["value"] is None, "Missing driver must not produce synthetic CPU sensor zeros"
    memory = next(device for device in devices if device["id"] == "/memory/physical")
    values = {sensor["id"]: sensor["value"] for sensor in memory["sensors"]}
    assert values["/memory/total"] > 0
    assert abs(values["/memory/used"] + values["/memory/available"] - values["/memory/total"]) < 0.001


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", required=True)
    parser.add_argument("--sample-output")
    args = parser.parse_args()
    assert os.path.isfile(args.exe), args.exe
    process, frames, errors = start(args.exe)
    try:
        first = frames.get(timeout=45)
        check_frame(first)
        # Native physical memory/volume percentages are snapshots, not rates.
        for device in first["hardware"]:
            for sensor in device["sensors"]:
                if sensor["unit"] == "B/s":
                    assert sensor["value"] is None, "First rate sample must be unavailable"
        last = first
        for _ in range(3):
            last = frames.get(timeout=15)
            check_frame(last)
        assert last["sampled_at_ms"] > first["sampled_at_ms"]
        if args.sample_output:
            Path(args.sample_output).write_text(json.dumps(last, ensure_ascii=False, indent=2), encoding="utf-8")
        process.stdin.write("quit\n")
        process.stdin.flush()
        assert process.wait(timeout=12) == 0
        print(json.dumps({
            "result": "passed", "samples": 4,
            "hardware": [{"kind": device["kind"], "name": device["name"],
                          "sensor_count": len(device["sensors"])} for device in last["hardware"]],
            "issues": last["issues"], "stderr_lines": len(errors),
        }, ensure_ascii=True))
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    process, frames, errors = start(args.exe)
    try:
        check_frame(frames.get(timeout=45))
        process.stdin.close()
        assert process.wait(timeout=12) == 0
        print("EOF shutdown: passed")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


if __name__ == "__main__":
    main()
