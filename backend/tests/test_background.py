import asyncio
import threading
import time
import unittest
from unittest import mock

from sqlalchemy.exc import OperationalError

from app import web
from app.services.background import ThreadRuns


class ThreadRunsTest(unittest.IsolatedAsyncioTestCase):
    async def test_cancelled_loop_waits_for_the_running_round(self):
        runs = ThreadRuns("test")
        started, finished = threading.Event(), threading.Event()

        def work():
            started.set()
            time.sleep(0.2)
            finished.set()

        async def loop():
            while True:
                await runs.run(work)

        task = asyncio.create_task(loop())
        await asyncio.to_thread(started.wait, 2)
        task.cancel()
        await runs.wait(timeout=2)
        self.assertTrue(finished.is_set())

    async def test_gives_up_after_the_grace_period(self):
        runs = ThreadRuns("test")
        release = threading.Event()
        task = asyncio.create_task(runs.run(lambda: release.wait(5)))
        await asyncio.sleep(0.05)
        task.cancel()
        with self.assertLogs("app.services.background", "WARNING"):
            await runs.wait(timeout=0.1)
        release.set()

    async def test_nothing_to_wait_for(self):
        await ThreadRuns("test").wait(timeout=0.1)


class LoopTest(unittest.IsolatedAsyncioTestCase):
    """The loops of the server: each goes on after a round that failed."""

    async def test_goes_on_after_a_failure(self):
        for loop, target, delays in (
            (web.enter_recurring, "recurring_service.run_scheduled", ["RECURRING_INTERVAL_SECONDS"]),
            (web.fetch_rates, "rate_service.run_scheduled", ["RATE_FIRST_DELAY_SECONDS", "RATE_INTERVAL_SECONDS"]),
            (web.sweep_receipts, "receipt_store.run_sweep", ["SWEEP_FIRST_DELAY_SECONDS", "SWEEP_INTERVAL_SECONDS"]),
        ):
            rounds = iter([OperationalError("", {}, Exception("locked")), RuntimeError("boom"), None])
            done = threading.Event()

            def work(*_args, rounds=rounds, done=done):
                error = next(rounds, None)
                if error is not None:
                    raise error
                done.set()

            with (
                self.subTest(target),
                mock.patch(f"app.web.{target}", work),
                mock.patch.multiple(web, **dict.fromkeys(delays, 0)),
                self.assertLogs(web.logger, "WARNING") as logs,
            ):
                task = asyncio.create_task(loop())
                self.assertTrue(await asyncio.to_thread(done.wait, 5))
                task.cancel()
                self.assertEqual([record.levelname for record in logs.records], ["WARNING", "ERROR"])
