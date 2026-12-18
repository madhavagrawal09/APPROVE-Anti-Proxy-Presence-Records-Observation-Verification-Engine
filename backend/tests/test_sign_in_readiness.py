from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.main import app, cfg, get_db


def test_sign_in_readiness_requires_a_working_database():
    class Database:
        unavailable = False

        def execute(self, query):
            if self.unavailable:
                raise OperationalError(str(query), {}, Exception("private connection details"))

    db = Database()
    app.dependency_overrides[get_db] = lambda: db
    try:
        client = TestClient(app)
        url = cfg.api_v1_prefix + "/auth/ready"
        ready = client.get(url)
        assert ready.status_code == 200
        assert ready.json() == {"status": "ready"}
        assert ready.headers["cache-control"] == "no-store"
        db.unavailable = True
        unavailable = client.get(url)
        assert unavailable.status_code == 503
        assert unavailable.json() == {"status": "unavailable"}
        assert unavailable.headers["cache-control"] == "no-store"
    finally:
        del app.dependency_overrides[get_db]
