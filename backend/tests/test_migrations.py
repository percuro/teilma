"""The migrations build the schema the models describe, on an empty database and back."""

import sqlite3
import tempfile
import unittest
from pathlib import Path

from app.db.database import Base
from tests.migration_support import alembic


class MigrationTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "app.db"

    def query(self, sql: str) -> list[tuple]:
        connection = sqlite3.connect(self.path)
        try:
            return connection.execute(sql).fetchall()
        finally:
            connection.close()

    def tables(self) -> set[str]:
        rows = self.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        return {name for (name,) in rows}

    def test_upgrade_creates_every_table_of_the_models(self):
        alembic(self.path, "upgrade", "head")
        self.assertEqual(self.tables() - {"alembic_version"}, set(Base.metadata.tables))

    def test_keys_made_before_survive_both_ways(self):
        alembic(self.path, "upgrade", "0001")
        connection = sqlite3.connect(self.path)
        with connection:
            connection.execute(
                "INSERT INTO users (id, username, display_name, password_hash, role, is_active) "
                "VALUES (1, 'alex', 'Alex', '-', 'admin', 1)"
            )
            connection.execute(
                "INSERT INTO api_tokens (id, user_id, label, token_hash, scopes) "
                "VALUES (7, 1, 'Start page', 'hash', 'balance,groups')"
            )
        connection.close()
        rows = "SELECT id, user_id, group_id, label, token_hash, scopes FROM api_tokens"
        before = self.query(rows)
        alembic(self.path, "upgrade", "head")
        self.assertEqual(self.query(rows), before)
        self.assertEqual(self.query("SELECT invite_group_id FROM api_tokens"), [(None,)])
        alembic(self.path, "downgrade", "0001")
        self.assertEqual(self.query(rows), before)

    def test_groups_made_before_survive_both_ways(self):
        alembic(self.path, "upgrade", "0002")
        connection = sqlite3.connect(self.path)
        with connection:
            connection.execute(
                "INSERT INTO users (id, username, display_name, password_hash, role, is_active) "
                "VALUES (1, 'alex', 'Alex', '-', 'admin', 1)"
            )
            connection.execute("INSERT INTO groups (id, name) VALUES (3, 'Flat')")
            connection.execute(
                "INSERT INTO memberships (id, group_id, user_id, role, active) VALUES (5, 3, 1, 'admin', 1)"
            )
        connection.close()
        rows = ("SELECT id, name, currency, simplify FROM groups", "SELECT id, group_id, user_id FROM memberships")
        before = [self.query(query) for query in rows]
        self.assertEqual([len(found) for found in before], [1, 1])
        alembic(self.path, "upgrade", "head")
        self.assertEqual([self.query(query) for query in rows], before)
        self.assertEqual(self.query("SELECT default_split FROM groups"), [(None,)])
        alembic(self.path, "downgrade", "0002")
        self.assertEqual([self.query(query) for query in rows], before)

    def test_downgrade_removes_everything(self):
        alembic(self.path, "upgrade", "head")
        alembic(self.path, "downgrade", "base")
        self.assertEqual(self.tables(), {"alembic_version"})


if __name__ == "__main__":
    unittest.main()
