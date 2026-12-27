"""Errors with a stable code for the client.

Every error the API raises on purpose carries a machine-readable ``code`` and
``params``; the interface translates them. ``message`` is an English fallback
for API users and logs:

    {"detail": {"code": "limit_reached", "params": {"limit": "members", "max": 20}, "message": "..."}}
"""

from fastapi import HTTPException, Request, status
from fastapi.responses import JSONResponse


class AppError(HTTPException):
    def __init__(self, status_code: int, code: str, message: str, headers: dict | None = None, **params):
        super().__init__(
            status_code=status_code,
            detail={"code": code, "params": params, "message": message},
            headers=headers,
        )
        self.code = code
        self.params = params


def error_body(code: str, message: str, **params) -> dict:
    """Response body for errors produced outside of exception handling (middleware)."""
    return {"detail": {"code": code, "params": params, "message": message}}


async def number_out_of_range(_: Request, exc: Exception) -> JSONResponse:
    """A number in the address that the database cannot even look up is the caller's mistake, not the server's."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=error_body("number_out_of_range", "A number is far too large"),
    )
