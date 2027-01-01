#!/usr/bin/env python3
"""Native local Daily feed/task list and saved-history read benchmark."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import platform
import re
import selectors
import shutil
import sqlite3
import statistics
import subprocess
import tempfile
import time

COMMIT = "36dac634baef4d6e18d70c4cc7262ad698082d51"
SOURCE = {
    "bin/daily.js": "a12531d4b7270b3a5c14e2ae51b0c313792cf299",
    "data/db.js": "90cefed9aa7046513c504f8f92f3ce6fd096213b",
    "server/index.js": "c638464738d518e85d6fe15e28a8f948dad4e0d6",
}
SCENARIOS = {"small": (1000, 20, 120), "large": (10000, 50, 400)}
FIXTURE_TASK = "fictional-0000"
LIMIT = 50

SCHEMA = """
CREATE TABLE updates (
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, category TEXT NOT NULL,
 markdown_content TEXT NOT NULL, tags TEXT, source_agent TEXT DEFAULT 'hermes',
 metadata TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, read_status INTEGER DEFAULT 0
);
CREATE TABLE tasks (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, command_or_prompt TEXT NOT NULL,
 schedule TEXT NOT NULL, status TEXT DEFAULT 'active', agent_type TEXT DEFAULT 'system',
 last_run_at DATETIME, next_run_at DATETIME, last_output TEXT
);
CREATE TABLE task_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
 run_at DATETIME DEFAULT CURRENT_TIMESTAMP, status TEXT NOT NULL, output TEXT
);
"""


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def blob(data: bytes) -> str:
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


def stage(repo, root):
    """Refuse unrelated/new code and omit all dispatch, provider and config sources."""
    root.mkdir()
    for relative, expected in SOURCE.items():
        src = (repo / relative).resolve(strict=True)
        if not src.is_relative_to(repo) or blob(src.read_bytes()) != expected:
            raise RuntimeError(f"Review the exact known-safe benchmark source first: {relative}")
        dst = root / relative
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(src.read_bytes())


def fixture(path, counts):
    updates, tasks, logs_per_task = counts
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    def ts(i):
        return (start + timedelta(minutes=i)).isoformat(timespec="seconds").replace("+00:00", "Z")
    with sqlite3.connect(path) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)
        db.executemany(
            "INSERT INTO updates (title,category,markdown_content,tags,source_agent,metadata,created_at,read_status) VALUES (?,?,?,?,?,?,?,?)",
            ((f"Fictional update {i:05}", ("custom","ai_tool","os_project","tech_news")[i%4],
              "Fictional local benchmark summary. " * 4, '["fictional","benchmark"]',
              "fixture", "{}", ts(i), i % 2) for i in range(updates)))
        db.executemany(
            "INSERT INTO tasks (id,name,command_or_prompt,schedule,status,agent_type,last_run_at,next_run_at,last_output) VALUES (?,?,?,?,?,?,?,?,?)",
            ((f"fictional-{i:04}", f"Fictional task {i:04}", "INERT TEXT NOT A COMMAND",
              "fixture-only", "paused", "fixture", ts(i), None, "Synthetic saved result")
             for i in range(tasks)))
        db.executemany(
            "INSERT INTO task_logs (task_id,run_at,status,output) VALUES (?,?,?,?)",
            ((f"fictional-{i:04}", ts(j), "success" if j % 10 else "error",
              f"Fictional previously saved log {j:04}; no actual task was executed. " * 2)
             for i in range(tasks) for j in range(logs_per_task)))
        db.commit()
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    # sqlite3's context manager commits but does not close the connection.
    db.close()


def snapshot(path):
    """Digest logical rows; not physical SQLite/WAL bytes or a read-only engine flag."""
    h = hashlib.sha256()
    counts = {}
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        for table in ("updates","tasks","task_logs"):
            n = 0
            h.update(table.encode() + b"\0")
            for row in db.execute(f"SELECT * FROM {table} ORDER BY id"):
                h.update(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode() + b"\n")
                n += 1
            counts[table] = n
    db.close()
    return counts, h.hexdigest()


def clean_env(home, db):
    return {"HOME": str(home), "PATH": os.defpath, "LC_ALL": "C.UTF-8",
            "TZ": "UTC", "DAILY_DB_PATH": str(db), "DAILY_PORT": "0"}


def ms(a,b):
    return round((b-a)/1_000_000,6)


def summarize(samples):
    s = sorted(samples)
    return {"n":len(s),"p50_ms":round(statistics.median(s),6),
            "p95_ms":s[math.ceil(.95*len(s))-1],"min_ms":s[0],"max_ms":s[-1],
            "samples_ms":samples}


def cli(node, source, args, env, cwd):
    start = time.perf_counter_ns()
    proc = subprocess.run([node,str(source/"bin/daily.js"),*args],
                          env=env,cwd=cwd,stdin=subprocess.DEVNULL,capture_output=True,
                          check=True,timeout=30)
    end = time.perf_counter_ns()
    return ms(start,end),proc.stdout


@contextmanager
def viewer(node,source,env,cwd):
    """Launch only our exact foreground viewer. No scheduler/MCP source is staged."""
    log = cwd/"viewer-stderr.log"
    with log.open("wb") as errors:
        start = time.perf_counter_ns()
        p = subprocess.Popen([node,str(source/"bin/daily.js"),"serve"],
                             env=env,cwd=cwd,stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE,stderr=errors)
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(p.stdout,selectors.EVENT_READ)
                if not sel.select(timeout=15):
                    raise TimeoutError("Own viewer did not announce its port")
                line = p.stdout.readline().decode()
            m = re.fullmatch(r"\[DAILY SERVER\] Running at http://127\.0\.0\.1:(\d+) \(task execution disabled\)\n",line)
            if not m:
                raise RuntimeError("Own viewer did not report task-disabled loopback address")
            port = int(m.group(1))
            if not 1 <= port <= 65535:
                raise RuntimeError("Invalid own viewer port")
            ready = time.perf_counter_ns()
            yield port,start,ready
        finally:
            if p.poll() is None:
                p.terminate()  # Only the process just created above.
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait(timeout=5)
            if p.stdout:
                p.stdout.close()


def history(port):
    start = time.perf_counter_ns()
    conn = http.client.HTTPConnection("127.0.0.1",port,timeout=10)
    try:
        conn.request("GET",f"/api/tasks/{FIXTURE_TASK}/logs?limit={LIMIT}")
        response = conn.getresponse()
        body = response.read()
        end = time.perf_counter_ns()
        if response.status != 200:
            raise RuntimeError("Own local history viewer did not return HTTP 200")
    finally:
        conn.close()
    rows = json.loads(body)
    if (len(rows) != LIMIT or any(row["task_id"] != FIXTURE_TASK
                                or not row["output"].startswith("Fictional") for row in rows)):
        raise RuntimeError("Unexpected history fixture response")
    return start,end,body


def run_scenario(node,source,root,counts,cli_runs,viewer_runs,steady_runs):
    root.mkdir()
    db = root/"fictional.sqlite"
    home = root/"home"
    home.mkdir()
    env = clean_env(home,db)
    fixture(db,counts)
    before = snapshot(db)
    file_bytes = db.stat().st_size
    feed, tasks = [], []
    outputs = {}
    def measure_cli(key,args,bucket):
        elapsed,out = cli(node,source,args,env,root)
        if key in outputs and outputs[key] != out:
            raise RuntimeError(f"Non-deterministic {key} output")
        outputs[key] = out
        if bucket is not None:
            bucket.append(elapsed)
    for _ in range(3):
        measure_cli("feed",["list","--limit",str(LIMIT)],None)
        measure_cli("task_table",["task","list"],None)
    for _ in range(cli_runs):
        measure_cli("feed",["list","--limit",str(LIMIT)],feed)
        measure_cli("task_table",["task","list"],tasks)
    if outputs["feed"].count(b"ID #") != LIMIT or outputs["task_table"].count(b"Fictional task") != counts[1]:
        raise RuntimeError("Unexpected CLI fixture row count")
    startup,first_req,combined,steady = [],[],[],[]
    for i in range(viewer_runs):
        child = root/f"viewer-{i}"
        child.mkdir()
        with viewer(node,source,env,child) as (port,t0,tready):
            req0,req1,body = history(port)
            startup.append(ms(t0,tready))
            first_req.append(ms(req0,req1))
            combined.append(ms(t0,req1))
            if "history" in outputs and outputs["history"] != body:
                raise RuntimeError("Non-deterministic history output")
            outputs["history"] = body
            if i == viewer_runs - 1:
                for j in range(steady_runs + 5):
                    req0,req1,body = history(port)
                    if body != outputs["history"]:
                        raise RuntimeError("History changed in steady session")
                    if j >= 5:
                        steady.append(ms(req0,req1))
    after = snapshot(db)
    if before != after or list(home.iterdir()):
        raise RuntimeError("Unexpected logical fixture mutation or implicit home data")
    return {"fixture":{"counts":before[0],"sqlite_file_bytes_before":file_bytes,"logical_rows_sha256":before[1],
                       "logical_rows_unchanged":True,"logs_per_task":counts[2]},
            "outputs":{k:{"bytes":len(v),"sha256":sha(v)} for k,v in outputs.items()},
            "feed_list_cli":summarize(feed),"task_list_cli":summarize(tasks),
            "fresh_viewer_startup":summarize(startup),
            "fresh_viewer_first_history_get":summarize(first_req),
            "fresh_viewer_start_to_history":summarize(combined),
            "steady_history_get":summarize(steady)}


def hardware(node):
    cpu = platform.processor()
    try:
        cpu = next(line.partition(":")[2].strip()
                   for line in Path("/proc/cpuinfo").read_text().splitlines()
                   if line.startswith("model name"))
    except (OSError,StopIteration):
        pass
    def read_optional(p):
        try:
            return Path(p).read_text().strip()
        except OSError:
            return None
    def node_info(args):
        return subprocess.check_output([node,*args],env={"PATH":os.defpath},text=True,timeout=10).strip()
    return {"os":platform.platform(),"cpu_model":cpu or None,
            "logical_cpu_count":os.cpu_count(),
            "affinity_cpu_count":len(os.sched_getaffinity(0)) if hasattr(os,"sched_getaffinity") else os.cpu_count(),
            "cgroup_cpu_max":read_optional("/sys/fs/cgroup/cpu.max"),
            "cgroup_memory_max_bytes":read_optional("/sys/fs/cgroup/memory.max"),
            "node":node_info(["--version"]),
            "node_sqlite":node_info(["-e","const {DatabaseSync}=require('node:sqlite');let d=new DatabaseSync(':memory:');console.log(d.prepare('SELECT sqlite_version() AS v').get().v);d.close()"]),
            "python":platform.python_version(),"fixture_sqlite":sqlite3.sqlite_version}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",type=Path,required=True,help="Reviewed checkout at measured source blobs")
    parser.add_argument("--output",type=Path,required=True,help="New JSON result file")
    parser.add_argument("--node",type=Path,default=shutil.which("node"))
    parser.add_argument("--cli-runs",type=int,default=20)
    parser.add_argument("--viewer-runs",type=int,default=8)
    parser.add_argument("--steady-runs",type=int,default=30)
    parser.add_argument("--scratch",type=Path,help="Existing writable temporary parent")
    args = parser.parse_args(argv)
    if not args.node or not 5<=args.cli_runs<=100 or not 3<=args.viewer_runs<=30 or not 5<=args.steady_runs<=200:
        parser.error("Node and bounded sample counts required")
    if args.output.exists():
        parser.error("choose a new output file")
    repo = args.repo.resolve(strict=True)
    node = str(Path(args.node).resolve(strict=True))
    started = datetime.now(timezone.utc).isoformat()
    with tempfile.TemporaryDirectory(prefix="daily-bench-",dir=args.scratch) as tmp:
        root = Path(tmp).resolve()
        source = root/"source"
        stage(repo,source)
        measured = {k:run_scenario(node,source,root/k,v,args.cli_runs,args.viewer_runs,args.steady_runs)
                    for k,v in SCENARIOS.items()}
    result = {"format":"daily-local-reads-benchmark-v1","source_commit":COMMIT,"source_blobs":SOURCE,
              "started_utc":started,"completed_utc":datetime.now(timezone.utc).isoformat(),
              "scope":"exact local CLI entrypoint and own task-disabled loopback viewer API; staged three-file source slice, not installed npm package, web/browser or task execution; fictional SQLite only",
              "environment":hardware(node),
              "method":{"clock":"perf_counter_ns; end before parsing",
                        "cli":"new process start through captured stdout/exit; three discarded warmups per command then alternating feed/task list",
                        "fresh_viewer":"new foreground process until announced task-disabled loopback address, first GET history, combined start to fully-read response; no OS cache flush",
                        "steady":"final own viewer, five discarded history requests then serial requests; new HTTP connection per request",
                        "p50":"median","p95":"nearest rank ceil(.95*n)",
                        "logical_integrity":"all synthetic rows hashed before/after; schema/WAL init may write metadata, not read-only SQLite mode"},
              "scenarios":measured,"actual_task_execution":0,
              "limits":"wall-clock only; no real user workspace, production package, viewer layout, service/provider, process dispatch, throughput, CPU/memory or cold OS cache claim"}
    with args.output.open("x",encoding="utf-8") as out:
        json.dump(result,out,indent=2)
        out.write("\n")
    print(json.dumps({k:{m:{"p50":x[m]["p50_ms"],"p95":x[m]["p95_ms"]}
                          for m in ("feed_list_cli","task_list_cli","fresh_viewer_start_to_history","steady_history_get")}
                      for k,x in measured.items()},indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
