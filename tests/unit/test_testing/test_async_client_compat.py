"""Exercise AsyncTestClient under both async pytest plugins."""

import asyncio

import pytest
from _pytest.fixtures import FixtureRequest

from litestar import Litestar, WebSocket, get, websocket
from litestar.testing import AsyncTestClient


@pytest.fixture
def anyio_backend(request: FixtureRequest) -> str:
    # pytest-asyncio's auto mode would claim AnyIO tests before AnyIO can run
    # them. The dedicated strict-mode CI invocation exercises both plugins.
    if request.config.getini("asyncio_mode") != "strict":
        pytest.skip("AnyIO test-client compatibility tests require asyncio_mode=strict")
    return "asyncio"


async def _exercise_async_client() -> None:
    events: list[str] = []
    loop = asyncio.get_running_loop()

    async def startup() -> None:
        assert asyncio.get_running_loop() is loop
        events.append("startup")

    async def shutdown() -> None:
        assert asyncio.get_running_loop() is loop
        events.append("shutdown")

    @get("/health")
    async def health() -> dict[str, str]:
        assert asyncio.get_running_loop() is loop
        events.append("request")
        return {"status": "ok"}

    @websocket("/echo")
    async def echo(socket: WebSocket) -> None:
        assert asyncio.get_running_loop() is loop
        await socket.accept()
        await socket.send_json(await socket.receive_json())
        await socket.close()

    app = Litestar(route_handlers=[health, echo], on_startup=[startup], on_shutdown=[shutdown])
    async with AsyncTestClient(app) as client:
        assert events == ["startup"]
        response = await client.get("/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
        async with await client.websocket_connect("/echo") as session:
            await session.send_json({"message": "hello"})
            assert await session.receive_json() == {"message": "hello"}
        assert events == ["startup", "request"]
    assert events == ["startup", "request", "shutdown"]


@pytest.mark.asyncio
async def test_async_test_client_pytest_asyncio() -> None:
    await _exercise_async_client()


@pytest.mark.anyio
async def test_async_test_client_anyio() -> None:
    await _exercise_async_client()
