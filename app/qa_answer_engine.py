from __future__ import annotations

from dataclasses import dataclass, field, replace
from pathlib import PurePath
from typing import Any, Literal, Mapping, Protocol

from app.qa_models import QaMode, QaSourceDraft


@dataclass(frozen=True)
class QaAnswerRequest:
    question: str
    conversation_context: str
    document_ids: tuple[str, ...]
    mode: QaMode
    limit: int = 5
    structured_output: bool = False
    job_id: str | None = None
    attempt: int | None = None
    document_names: tuple[tuple[str, str], ...] = field(default=(), repr=False)


@dataclass(frozen=True)
class QaAnswerResult:
    answer: str
    sources: tuple[QaSourceDraft, ...]
    mode: QaMode
    comparison: Mapping[str, Any] | None = None
    comparison_format: str | None = None
    graph_sources: tuple[QaSourceDraft, ...] = ()


class QaEngineError(RuntimeError):
    def __init__(self, code: str, retryable: bool) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


class QaAnswerEngine(Protocol):
    def answer(
        self,
        runtime: object,
        request: QaAnswerRequest,
        *,
        progress_callback: object | None = None,
        cancel_event: object | None = None,
    ) -> QaAnswerResult: ...


class RagQaAnswerEngine:
    def __init__(self, *, enable_summary_workflow: bool = False) -> None:
        self.enable_summary_workflow = enable_summary_workflow

    def answer(
        self,
        runtime: object,
        request: QaAnswerRequest,
        *,
        progress_callback: object | None = None,
        cancel_event: object | None = None,
    ) -> QaAnswerResult:
        kwargs: dict[str, Any] = {
            "query": request.question,
            "conversation_context": request.conversation_context,
            "document_ids": list(request.document_ids),
            "mode": request.mode,
            "limit": request.limit,
            "min_score": 0.12,
            "structured_output": request.structured_output,
        }
        if progress_callback is not None:
            kwargs["progress_callback"] = progress_callback
        if cancel_event is not None:
            kwargs["cancel_event"] = cancel_event

        if (
            self.enable_summary_workflow
            and request.mode == "summary"
            and len(request.document_ids) > 1
        ):
            kwargs["use_summary_workflow"] = True

        if request.mode == "summary" and request.job_id is not None:
            kwargs["summary_job_id"] = request.job_id
            kwargs["summary_attempt"] = request.attempt
            if request.document_names:
                kwargs["summary_document_names"] = dict(request.document_names)

        result = runtime.rag_tool.execute_result("ask", **kwargs)
        if not result.success:
            raise QaEngineError(
                str(result.error_code or "QA_ENGINE_UNAVAILABLE"),
                bool(result.retryable),
            )

        rag_sources = tuple(
            _source_draft(item, "rag")
            for item in _mapping_items(result.data.get("sources"))
        )
        summary_document_names = None
        if request.mode == "summary":
            summary_document_names = {
                source.document_id: source.document_name
                for source in rag_sources
                if source.document_id in request.document_ids and source.document_name
            }
        graph_sources = tuple(
            _graph_source_draft(item, request.document_ids, summary_document_names)
            for item in _mapping_items(result.data.get("graph_sources"))
        )
        comparison = result.data.get("comparison")
        return QaAnswerResult(
            answer=str(result.message),
            sources=(*rag_sources, *graph_sources),
            mode=request.mode,
            comparison=comparison if isinstance(comparison, Mapping) else None,
            comparison_format=_optional_text(result.data.get("comparison_format")),
            graph_sources=graph_sources,
        )


def _mapping_items(value: object) -> tuple[Mapping[str, Any], ...]:
    if not isinstance(value, (list, tuple)):
        return ()
    return tuple(item for item in value if isinstance(item, Mapping))


def _graph_source_draft(
    raw: Mapping[str, Any], document_ids: tuple[str, ...],
    summary_document_names: Mapping[str, str] | None = None,
) -> QaSourceDraft:
    members = raw.get("member_document_ids")
    if raw.get("kind") == "canonical_entity" and isinstance(members, (list, tuple)):
        anchors = sorted(doc_id for doc_id in document_ids if doc_id in members)
        if anchors:
            # Storage requires one real document per citation. Anchor the shared
            # citation to a contributing document without changing its stable ID.
            raw = {
                **raw,
                "document_id": anchors[0],
                "document_name": "跨文档图谱",
                "excerpt": raw.get("name"),
            }
    source = _source_draft(raw, "graph")
    kind = raw.get("kind")
    if (
        summary_document_names is None
        or raw.get("document_id") not in document_ids
        or kind not in ("entity", "relation", "canonical_entity")
    ):
        return source

    document_name = source.document_name or summary_document_names.get(source.document_id) or "图谱来源"
    excerpt = source.excerpt.strip()
    if kind == "entity" and not excerpt:
        excerpt = _optional_text(raw.get("name"), limit=240) or ""
    if kind == "relation" and not excerpt:
        relation_type = _optional_text(raw.get("type")) or "关系"
        excerpt = f"{relation_type}（暂无图谱证据片段）"
    return replace(
        source,
        document_name=document_name,
        excerpt=excerpt,
        reference=source.reference or f"[{source.citation_id}] {document_name}",
    )


def _source_draft(
    raw: Mapping[str, Any], source_type: Literal["rag", "graph"]
) -> QaSourceDraft:
    page = raw.get("page_number")
    raw_name = str(raw.get("file_name") or raw.get("document_name") or "")
    document_name = PurePath(raw_name.replace("\\", "/")).name
    return QaSourceDraft(
        citation_id=str(raw.get("citation_id") or "")[:100],
        document_id=str(raw.get("document_id") or "")[:200],
        document_name=document_name[:300],
        page_number=page if isinstance(page, int) and not isinstance(page, bool) else None,
        section=_optional_text(raw.get("section"), limit=300),
        excerpt=str(raw.get("excerpt") or "")[:2000],
        reference=str(raw.get("reference") or "")[:1000],
        truncated=bool(raw.get("truncated")),
        source_type=source_type,
    )


def _optional_text(value: object, *, limit: int = 100) -> str | None:
    text = str(value or "").strip()
    return text[:limit] if text else None
