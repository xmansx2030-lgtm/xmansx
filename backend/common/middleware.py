"""Request ID + Structured request logging."""

import logging
import re
import time
import uuid

from django.conf import settings
from django.http import HttpRequest, HttpResponse
from django.utils import timezone

from accounts.parent_session import PARENT_ONLY_KEY
from common.logging import request_id_var
from operations.metrics import registry

logger = logging.getLogger("xmansx.request")

REQUEST_ID_HEADER = "X-Request-ID"
# نقبل معرفًا خارجيًا فقط إذا كان بصيغة آمنة (منع log injection عبر الهيدر)
_SAFE_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")


class RequestIDMiddleware:
    """يولد أو يمرر request_id لكل طلب ويعيده في Response header."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        incoming = request.headers.get(REQUEST_ID_HEADER, "")
        request_id = incoming if _SAFE_REQUEST_ID.match(incoming) else uuid.uuid4().hex
        request.request_id = request_id
        token = request_id_var.set(request_id)
        try:
            response = self.get_response(request)
        finally:
            request_id_var.reset(token)
        response[REQUEST_ID_HEADER] = request_id
        return response


class RequestLogMiddleware:
    """سجل بنيوي لكل طلب: method, path, status_code, duration_ms.

    لا يسجل headers ولا cookies ولا body.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        start = time.perf_counter()
        response = self.get_response(request)
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        route = getattr(getattr(request, "resolver_match", None), "route", None) or "unmatched"
        registry.observe_http(
            method=request.method,
            route=route,
            status_code=response.status_code,
            duration_ms=duration_ms,
        )
        logger.info(
            "request",
            extra={
                "method": request.method,
                "route": route,
                "status_code": response.status_code,
                "duration_ms": duration_ms,
                "school_id": getattr(getattr(request, "school", None), "id", None),
            },
        )
        return response


class SessionActivityMiddleware:
    """Renew an authenticated rolling session at a bounded cadence.

    Django's ``SESSION_SAVE_EVERY_REQUEST`` makes a database-backed session write
    on every successful request. That is especially expensive for the live
    polling screens. We retain the same rolling-expiry model, but mark the
    session modified at most once per configured interval.
    """

    _LAST_ACTIVITY_KEY = "_session_activity_touched_at"

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        response = self.get_response(request)
        if response.status_code >= 500:
            return response

        user = getattr(request, "user", None)
        session = getattr(request, "session", None)
        if session is None or user is None or not user.is_authenticated:
            return response
        if session.get(PARENT_ONLY_KEY) or request.path.startswith("/api/v1/parent/"):
            return response

        now = int(timezone.now().timestamp())
        last_activity = session.get(self._LAST_ACTIVITY_KEY)
        interval = settings.SESSION_ACTIVITY_TOUCH_INTERVAL_SECONDS
        if not isinstance(last_activity, int) or now - last_activity >= interval:
            session[self._LAST_ACTIVITY_KEY] = now
        return response


class ResponseSecurityMiddleware:
    """Headers shared by Django and private file responses.

    API responses are never browser-cached. The PWA only caches fingerprinted frontend
    assets, but this response policy is a second independent guard against accidental
    persistence of tenant data.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        response = self.get_response(request)
        response.setdefault(
            "Permissions-Policy",
            "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
        )
        response.setdefault("Cross-Origin-Resource-Policy", "same-origin")

        if request.path.startswith("/api/"):
            response["Cache-Control"] = "private, no-store, max-age=0"
            response["Pragma"] = "no-cache"
            response["Expires"] = "0"
        return response
