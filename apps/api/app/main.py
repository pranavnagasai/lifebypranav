from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from . import auth, brokers, statements, sync
from .config import settings
from .db import engine
from .parser import MAX_BYTES

app = FastAPI(title="LIFE", docs_url="/docs" if settings.is_local else None, redoc_url=None,
              openapi_url="/openapi.json" if settings.is_local else None)


@app.middleware("http")
async def guard(request: Request, call_next):
    # Reject oversized bodies before they are buffered.
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        size = request.headers.get("content-length")
        if size is None or not size.isdigit():
            return JSONResponse({"detail": "Content-Length required."}, 411)
        if int(size) > MAX_BYTES + 100_000:
            return JSONResponse({"detail": {"code": "too_large", "message": "This file is over 10 MB."}}, 413)
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


# Added last so it is outermost and error responses carry CORS headers too.
app.add_middleware(CORSMiddleware, allow_origins=settings.origins, allow_credentials=False,
                   allow_methods=["GET", "POST"], allow_headers=["Authorization", "Content-Type"])
for r in (auth.router, sync.router, statements.router, brokers.router):
    app.include_router(r)


@app.get("/api/health")
def health():
    try:
        with engine.connect() as c:
            c.execute(text("SELECT 1"))
    except Exception as e:
        raise HTTPException(503, "Database unavailable.") from e
    return {"ok": True}
