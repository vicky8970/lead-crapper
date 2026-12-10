from fastapi import APIRouter

from app.api.routes import auto_scrape, consultation, email, india, leads, scrape, settings

api_router = APIRouter()
api_router.include_router(leads.router)
api_router.include_router(scrape.router)
api_router.include_router(email.router)
api_router.include_router(settings.router)
api_router.include_router(auto_scrape.router)
api_router.include_router(consultation.router)
api_router.include_router(india.router)
