from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import PlainTextResponse

from app.api.deps import rate_limit, require_api_key
from app.db import get_db
from app.db.repository import (
    clear_all_leads,
    generate_leads_csv,
    get_lead_metrics,
    search_leads,
)
from app.services.utils import sanitize_string

router = APIRouter(tags=["leads"])


@router.get("/api/leads")
async def api_leads(q: str | None = None, _: None = Depends(rate_limit)):
    db = await get_db()
    query = sanitize_string(q or "", 100)
    leads = await search_leads(db, query)
    return {"count": len(leads), "leads": leads}


@router.get("/api/leads/metrics")
async def api_metrics(_: None = Depends(rate_limit)):
    db = await get_db()
    return await get_lead_metrics(db)


@router.get("/api/download/csv")
async def api_csv(_: None = Depends(rate_limit)):
    db = await get_db()
    csv_data = await generate_leads_csv(db)
    return PlainTextResponse(
        csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="leads.csv"'},
    )


@router.post("/api/clear")
async def api_clear(
    request: Request,
    confirm: str | None = Query(default=None),
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    ok = confirm == "true"
    if not ok:
        try:
            body = await request.json()
            ok = body.get("confirm") is True or body.get("confirm") == "true"
        except Exception:
            ok = False
    if not ok:
        return {
            "status": "error",
            "message": "Confirmation parameter 'confirm=true' is required to clear lead files.",
        }
    db = await get_db()
    result = await clear_all_leads(db)
    return {"status": "success", **result}
