class ReviewCitation {
    document_id: string,
    revision_id: string,
    page_number: int?,
    snippet: string,
}

class SourceLocator {
    document_id: string,
    revision_id: string,
    page_number: int?,
}

class SourceQuote {
    source_number: int,
    snippet: string @description("One exact, contiguous excerpt from the numbered source."),
}

class FindingDraft {
    kind: "weak_claim" | "counterexample" | "missing_experiment",
    explanation: string,
    missing_evidence: string?,
    citations: SourceQuote[],
}

class ReviewDraft {
    proposed_content: string?,
    findings: FindingDraft[],
    rationale: string,
}

class Finding {
    kind: "weak_claim" | "counterexample" | "missing_experiment",
    explanation: string,
    missing_evidence: string?,
    citations: ReviewCitation[],
}

class ReviewResult {
    findings: Finding[],
    proposed_content: string?,
    rationale: string,
}

class ReviewRun {
    review: ReviewResult,
    input_tokens: int,
    output_tokens: int,
}

function generate_review(request_json: string, instructions: string) -> ReviewDraft {
    client: openai.ResponsesClient.new()
    prompt: `
        ${role("system")}
        ${instructions}
        For the counterexample finding, give a concrete scenario that would
        undermine the claim. If none was observed, say how a specific untested
        workload or criterion could reverse the conclusion, and state that the
        outcome is unknown. Cite the source that establishes the evidence limit.
        For a proposal refresh, apply the feedback in the replacement text itself.
        When a supplied measured comparison supports the requested revision, include
        the compared options, measured values with units, and tested conditions in
        proposed_content. In the weak_claim finding, cite the exact source sentence
        or sentences that report those values. The proposal displays these quotes
        as evidence, so cite the measurements as well as any relevant test limits.
        If the evidence lacks the comparison, state that limit without inventing results.
        ${role("user")}
        ${request_json}
    `
}

function bind_citation(quote: SourceQuote, sources: SourceLocator[]) -> ReviewCitation
    throws baml.errors.InvalidArgument
{
    if (quote.source_number < 1 || quote.source_number > sources.length()) {
        throw baml.errors.InvalidArgument {
            message: "Review returned an unknown source number.",
        };
    }
    let source = sources[quote.source_number - 1];
    ReviewCitation {
        document_id: source.document_id,
        revision_id: source.revision_id,
        page_number: source.page_number,
        snippet: quote.snippet,
    }
}

function review_assignment(
    request_json: string,
    source_locators_json: string,
    instructions: string,
    protocol: "openai_responses" | "openai_chat_completions",
    model: string,
    base_url: string,
    api_key: string,
    timeout_seconds: float,
    max_output_tokens: int,
    headers: map<string, string>,
) -> string {
    let timeout = baml.time.Duration.from_milliseconds((timeout_seconds * 1000.0).iceil());
    let client: ai.Client = match (protocol) {
        "openai_responses" => openai.ResponsesClient.new(
            model = model,
            base_url = base_url,
            api_key = api_key,
            headers = headers,
            timeout = timeout,
            max_output_tokens = max_output_tokens,
            store = false,
            capture_wire = false,
            structured_output = true,
        ),
        "openai_chat_completions" => openai.ChatClient.new(
            model = model,
            base_url = base_url,
            api_key = api_key,
            headers = headers,
            request_body = baml.json.from({ "store": false }),
            timeout = timeout,
            max_tokens = max_output_tokens,
            capture_wire = false,
            structured_output = true,
        ),
    };
    let result = ai.Agent.new(client = client, max_steps = 1, schema_attempts = 1)
        .run(generate_review@spec(request_json, instructions));
    let sources = baml.json.decode<SourceLocator[]>(source_locators_json);
    let draft = result.value;
    let findings = draft.findings.map((finding) -> {
        Finding {
            kind: finding.kind,
            explanation: finding.explanation,
            missing_evidence: finding.missing_evidence,
            citations: finding.citations.map((quote) -> { bind_citation(quote, sources) }),
        }
    });
    baml.json.stringify(ReviewRun {
        review: ReviewResult {
            findings: findings,
            proposed_content: draft.proposed_content,
            rationale: draft.rationale,
        },
        input_tokens: result.usage
            .reduce((sum, entry) -> { sum + (entry.usage.input_tokens ?? 0) }, 0),
        output_tokens: result.usage.reduce(
            (sum, entry) -> { sum + (entry.usage.output_tokens ?? 0) },
            0,
        ),
    })
}

test "review keeps document revision and quote together" {
    let review = generate_review@spec("{}", "Review supplied evidence.").parse(
        `{"findings":[{"kind":"weak_claim","explanation":"Unmeasured latency.","missing_evidence":null,"citations":[{"source_number":1,"snippet":"Latency improves."}]}],"proposed_content":null,"rationale":"Check the latency claim."}`,
    );
    let citation = bind_citation(review.findings[0].citations[0], [
        SourceLocator {
            document_id: "doc",
            revision_id: "rev",
            page_number: 2,
        },
    ]);
    assert.equal(citation.document_id, "doc");
    assert.equal(citation.revision_id, "rev");
    assert.equal(citation.page_number, 2);
    assert.equal(citation.snippet, "Latency improves.")
}

test "review rejects a source number outside the supplied excerpts" {
    let citation = bind_citation(
        SourceQuote {
            source_number: 0,
            snippet: "Latency improves.",
        },
        [
            SourceLocator {
                document_id: "doc",
                revision_id: "rev",
            },
        ],
    ) catch (error) {
        baml.errors.InvalidArgument => null,
    };
    assert.equal(citation, null)
}
