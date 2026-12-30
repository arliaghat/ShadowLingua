import unittest

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.main import API_TOKEN, app


class CompanionApiAuthenticationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_auth_session_returns_ephemeral_token_only_to_allowed_origin(self) -> None:
        response = self.client.post(
            "/api/auth/session",
            headers={
                "Origin": "http://localhost:5173",
                "X-ShadowLingua-Client": "web-app",
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"access_token": API_TOKEN})
        self.assertEqual(response.headers.get("cache-control"), "no-store")

    def test_auth_session_rejects_untrusted_origin(self) -> None:
        response = self.client.post(
            "/api/auth/session",
            headers={
                "Origin": "https://untrusted.example",
                "X-ShadowLingua-Client": "web-app",
            },
        )

        self.assertEqual(response.status_code, 403)

    def test_auth_session_rejects_missing_origin(self) -> None:
        response = self.client.post(
            "/api/auth/session",
            headers={"X-ShadowLingua-Client": "web-app"},
        )

        self.assertEqual(response.status_code, 403)

    def test_health_requires_a_valid_bearer_token(self) -> None:
        response = self.client.get(
            "/api/health",
            headers={
                "Origin": "http://localhost:5173",
                "X-ShadowLingua-Client": "web-app",
            },
        )

        self.assertEqual(response.status_code, 401)

    def test_health_rejects_an_invalid_bearer_token(self) -> None:
        response = self.client.get(
            "/api/health",
            headers={
                "X-ShadowLingua-Client": "web-app",
                "Origin": "http://localhost:5173",
                "Authorization": "Bearer invalid-token",
            },
        )

        self.assertEqual(response.status_code, 401)

    def test_health_accepts_the_authenticated_web_client(self) -> None:
        response = self.client.get(
            "/api/health",
            headers={
                "X-ShadowLingua-Client": "web-app",
                "Origin": "http://localhost:5173",
                "Authorization": f"Bearer {API_TOKEN}",
            },
        )

        self.assertEqual(response.status_code, 200)

    def test_health_rejects_untrusted_origin_even_with_valid_token(self) -> None:
        response = self.client.get(
            "/api/health",
            headers={
                "Origin": "https://untrusted.example",
                "X-ShadowLingua-Client": "web-app",
                "Authorization": f"Bearer {API_TOKEN}",
            },
        )

        self.assertEqual(response.status_code, 403)

    def test_websocket_rejects_missing_authentication(self) -> None:
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect(
                "/api/live-captions",
                headers={"Origin": "http://localhost:5173"},
            ):
                pass

    def test_websocket_accepts_authenticated_allowed_origin(self) -> None:
        with self.client.websocket_connect(
            f"/api/live-captions?access_token={API_TOKEN}",
            headers={"Origin": "http://localhost:5173"},
        ) as websocket:
            websocket.close()


if __name__ == "__main__":
    unittest.main()
