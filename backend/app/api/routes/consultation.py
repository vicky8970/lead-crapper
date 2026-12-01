from fastapi import APIRouter, Depends

from app.api.deps import rate_limit
from app.config import get_settings
from app.db import get_db
from app.db.repository import save_consultation
from app.models.schemas import ConsultationIn
from app.services.resend_client import send_consultation_notification
from app.services.utils import sanitize_string

router = APIRouter(tags=["consultation"])


@router.post("/api/consultation")
async def consultation(body: ConsultationIn, _: None = Depends(rate_limit)):
    name = sanitize_string(body.name, 100)
    whatsapp = sanitize_string(body.whatsapp, 50)
    if not name or not whatsapp:
        return {"status": "error", "message": "Both Name and WhatsApp number are required."}

    db = await get_db()
    try:
        db_result = await save_consultation(db, name, whatsapp)
        email_result = {"success": False}
        try:
            email_result = await send_consultation_notification(
                get_settings(), name=name, whatsapp=whatsapp
            )
        except Exception as e:
            print("[Consultation Notification Email Error]", e)
        return {
            "status": "success",
            "message": "Consultation booked successfully. Notification dispatched.",
            "id": db_result.get("id"),
            "email_sent": bool(email_result.get("success")),
        }
    except Exception as e:
        return {"status": "error", "message": str(e)}
