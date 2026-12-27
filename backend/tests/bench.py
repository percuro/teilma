"""How fast the pages load with a large household: not a test, run by hand before and after a change.

    ../.venv/bin/python -m tests.bench            300 tasks in 8 lists, 4 people, 600 entries in the log
    ../.venv/bin/python -m tests.bench --small    a tenth of that, to try the script

Fills a household through the API (as people would), in an SQLite file with the pragmas of the
app, then times each GET a page makes: the median and the slowest of 20 calls, and the size of
the answer. The board (Today and the lists) should stay under BOARD_BUDGET_MS; the exit code is
1 when its median does not.
"""

import argparse
import statistics
import sys
import tempfile
import time
from datetime import timedelta
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.database import Base, configure_sqlite
from tests.support import ApiTestEnvironment, accept

BOARD_BUDGET_MS = 100
LISTS = ["Küche", "Bad", "Wohnzimmer", "Garten", "Keller", "Auto", "Papierkram", "Kinder"]
RULES = [
    {"freq": "day"},
    {"freq": "week"},
    {"freq": "week", "interval": 2, "weekdays": 0b0001001},
    {"freq": "month", "month_day": -1},
    {"freq": "month", "nth": 2, "nth_weekday": 1},
    {"freq": "month", "interval": 3, "base": "floating"},
    {"freq": "year", "month": 3, "month_day": 15},
    {"freq": "once"},
]


def fill(env: ApiTestEnvironment, scale: float) -> tuple[object, str, int]:
    env.create_user("alex", display_name="Alex", role="admin")
    alex = env.client("alex")
    group = alex.post("/v1/groups", json={"name": "Groß"}).json()
    base = f"/v1/groups/{group['id']}"
    invite = alex.post(f"{base}/invites").json()
    accept(env.client(None), invite["url"], username="sam", display_name="Sam", password="sicheres-passwort-123")
    for name in ("Emma", "Ben"):
        alex.post(f"{base}/members", json={"display_name": name})
    people = [m["user_id"] for m in alex.get(base).json()["members"]]
    lists = [alex.post(f"{base}/lists", json={"name": name}).json()["id"] for name in LISTS]

    today = env.today
    started = time.perf_counter()
    tasks = []
    for number in range(int(300 * scale)):
        rule = RULES[number % len(RULES)]
        body = {"list_id": lists[number % len(lists)], "title": f"Aufgabe {number}", "rule": rule}
        if rule["freq"] == "once":
            body["due_on"] = (today + timedelta(days=number % 20 - 5)).isoformat() if number % 3 else None
        else:
            body["anchor_on"] = (today - timedelta(days=number % 30)).isoformat()
        mode = ("person", "rotation", "open")[number % 3]
        body["assign_mode"] = mode
        if mode == "person":
            body["assignee_id"] = people[number % len(people)]
        elif mode == "rotation":
            body["rotation"] = people[number % 2 :]
        response = alex.post(f"{base}/tasks", json=body)
        assert response.status_code == 201, response.text
        tasks.append(response.json())
    print(f"{len(tasks)} tasks in {time.perf_counter() - started:.1f} s")

    started = time.perf_counter()
    ticked = 0
    # The version of each task, from the answers: a tick needs the one it was made on
    current = {task["id"]: task for task in tasks}
    for number in range(int(600 * scale)):
        task = current[tasks[(number * 7) % len(tasks)]["id"]]
        if task["closed"]:
            continue
        response = alex.post(
            f"{base}/tasks/{task['id']}/done",
            json={
                "version": task["version"],
                "done_on": (today - timedelta(days=number % 14)).isoformat(),
                "done_by": people[number % len(people)],
            },
        )
        if response.status_code == 200:
            current[task["id"]] = response.json()["task"]
            ticked += 1
    print(f"{ticked} ticks in {time.perf_counter() - started:.1f} s")
    return alex, base, tasks[len(tasks) // 2]["id"]


def measure(client, path: str, rounds: int) -> tuple[float, float, int]:
    times = []
    size = 0
    for _ in range(rounds):
        started = time.perf_counter()
        response = client.get(path)
        times.append((time.perf_counter() - started) * 1000)
        assert response.status_code == 200, (path, response.text)
        size = len(response.content)
    return statistics.median(times), max(times), size


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--small", action="store_true")
    parser.add_argument("--rounds", type=int, default=20)
    args = parser.parse_args()

    env = ApiTestEnvironment()
    with tempfile.TemporaryDirectory() as directory:
        # A file, like the app has, instead of the tests' in-memory database
        env.engine.dispose()
        env.engine = create_engine(
            f"sqlite:///{Path(directory) / 'bench.db'}", connect_args={"check_same_thread": False, "timeout": 30}
        )
        configure_sqlite(env.engine)
        Base.metadata.create_all(env.engine)
        env.SessionLocal = sessionmaker(bind=env.engine, autoflush=False)
        try:
            client, base, task_id = fill(env, 0.1 if args.small else 1.0)
            pages = {
                "board": f"{base}/board",
                "distribution 4 w": f"{base}/distribution",
                "distribution 3 m": f"{base}/distribution?days=91",
                "task history": f"{base}/tasks/{task_id}/history",
                "group": base,
                "export": f"{base}/export.json",
            }
            print(f"\n{'GET':<18}{'median ms':>10}{'max ms':>10}{'kB':>9}")
            board = 0.0
            for name, path in pages.items():
                median, slowest, size = measure(client, path, args.rounds)
                board = median if name == "board" else board
                print(f"{name:<18}{median:>10.1f}{slowest:>10.1f}{size / 1024:>9.1f}")
        finally:
            env.close()
    within = board < BOARD_BUDGET_MS
    print(f"\nboard {board:.1f} ms, budget {BOARD_BUDGET_MS} ms: {'ok' if within else 'too slow'}")
    return 0 if within else 1


if __name__ == "__main__":
    sys.exit(main())
