# Tool catalog

> Generated. 4 available,
> 32 PROPOSED.
> A proposed tool has no backend in this repository and must return
> `tool_unavailable`; it is never presented as callable.

| Tool id | Name | Domain | Availability | Approval | Scopes |
| --- | --- | --- | --- | --- | --- |
| tol_repository-search | Repository search | workspace | available | false | workspace:read |
| tol_file-reader | File reader | workspace | available | false | workspace:read |
| tol_test-runner | Test runner | verification | available | true | workspace:execute |
| tol_diff-reader | Diff reader | workspace | available | false | workspace:read |
| tol_web-researcher | Web researcher | research | unavailable | true | network:read |
| tol_citation-indexer | Citation indexer | research | unavailable | false | workspace:write |
| tol_schema-validator | Schema validator | contracts | unavailable | false | workspace:read |
| tol_diagram-renderer | Diagram renderer | architecture | unavailable | false | workspace:write |
| tol_reachability-prober | Reachability prober | network | unavailable | true | network:execute |
| tol_packet-capture | Packet capture | network | unavailable | true | network:execute |
| tol_topology-graph | Topology graph | network | unavailable | false | network:read |
| tol_syscall-tracer | Syscall tracer | operating-systems | unavailable | true | host:execute |
| tol_memory-profiler | Memory profiler | operating-systems | unavailable | true | host:execute |
| tol_disk-analyzer | Disk analyser | operating-systems | unavailable | false | host:read |
| tol_vm-image-builder | VM image builder | operating-systems | unavailable | true | infrastructure:write |
| tol_dataset-sampler | Dataset sampler | ai-data | unavailable | false | data:read |
| tol_embedding-batch | Embedding batch | ai | unavailable | true | model:execute |
| tol_model-evaluator | Model evaluator | ai | unavailable | true | model:execute |
| tol_vector-index | Vector index | ai | unavailable | false | data:write |
| tol_query-planner | Query planner | data | unavailable | false | data:read |
| tol_schema-migrator | Schema migrator | data | unavailable | true | data:write |
| tol_load-generator | Load generator | performance | unavailable | true | network:execute |
| tol_broker-inspector | Broker inspector | distributed | unavailable | false | infrastructure:read |
| tol_api-contract-checker | API contract checker | contracts | unavailable | true | network:read |
| tol_browser-runner | Browser runner | frontend | unavailable | true | network:execute |
| tol_lighthouse-runner | Lighthouse runner | frontend | unavailable | true | network:execute |
| tol_a11y-scanner | Accessibility scanner | accessibility | unavailable | false | network:execute |
| tol_bundle-analyzer | Bundle analyser | frontend | unavailable | true | workspace:execute |
| tol_container-builder | Container builder | deployment | unavailable | true | infrastructure:write |
| tol_k8s-linter | Kubernetes manifest linter | deployment | unavailable | false | workspace:read |
| tol_deploy-verifier | Deployment verifier | deployment | unavailable | true | infrastructure:read |
| tol_secret-scanner | Secret scanner | security | unavailable | false | workspace:read |
| tol_dependency-auditor | Dependency auditor | security | unavailable | false | workspace:read |
| tol_fuzz-runner | Fuzz runner | security | unavailable | true | workspace:execute |
| tol_coverage-reporter | Coverage reporter | testing | unavailable | false | workspace:read |
| tol_log-correlator | Log correlator | observability | unavailable | false | infrastructure:read |

## Contract detail

### Repository search (`tol_repository-search`)

Search file contents in the workspace by pattern and return matching paths and lines.

- Input: `sch_tol_repository-search_in`
- Output: `sch_tol_repository-search_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: available

### File reader (`tol_file-reader`)

Read a workspace text file, optionally a line range, for analysis and review.

- Input: `sch_tol_file-reader_in`
- Output: `sch_tol_file-reader_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: available

### Test runner (`tol_test-runner`)

Run a declared project check or test command and return output with its real exit status.

- Input: `sch_tol_test-runner_in`
- Output: `sch_tol_test-runner_out`
- Scopes: workspace:execute
- Requires approval: true
- Availability: available

### Diff reader (`tol_diff-reader`)

Return the current change set for review against a baseline revision.

- Input: `sch_tol_diff-reader_in`
- Output: `sch_tol_diff-reader_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: available

### Web researcher (`tol_web-researcher`)

Fetch a public page or specification and return its text with the URL and retrieval time.

- Input: `sch_tol_web-researcher_in`
- Output: `sch_tol_web-researcher_out`
- Scopes: network:read
- Requires approval: true
- Availability: unavailable

### Citation indexer (`tol_citation-indexer`)

Index sources and claims so every assertion can be traced to a URL and quote.

- Input: `sch_tol_citation-indexer_in`
- Output: `sch_tol_citation-indexer_out`
- Scopes: workspace:write
- Requires approval: false
- Availability: unavailable

### Schema validator (`tol_schema-validator`)

Validate a document against a JSON Schema and return field-level errors.

- Input: `sch_tol_schema-validator_in`
- Output: `sch_tol_schema-validator_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: unavailable

### Diagram renderer (`tol_diagram-renderer`)

Render a declared diagram source (topology, flow, dependency) to an image or SVG.

- Input: `sch_tol_diagram-renderer_in`
- Output: `sch_tol_diagram-renderer_out`
- Scopes: workspace:write
- Requires approval: false
- Availability: unavailable

### Reachability prober (`tol_reachability-prober`)

Probe a network path and return per-hop reachability and latency evidence.

- Input: `sch_tol_reachability-prober_in`
- Output: `sch_tol_reachability-prober_out`
- Scopes: network:execute
- Requires approval: true
- Availability: unavailable

### Packet capture (`tol_packet-capture`)

Capture and filter traffic on an interface, returning a bounded capture artifact.

- Input: `sch_tol_packet-capture_in`
- Output: `sch_tol_packet-capture_out`
- Scopes: network:execute
- Requires approval: true
- Availability: unavailable

### Topology graph (`tol_topology-graph`)

Build a graph of devices, links and addressing from discovered state.

- Input: `sch_tol_topology-graph_in`
- Output: `sch_tol_topology-graph_out`
- Scopes: network:read
- Requires approval: false
- Availability: unavailable

### Syscall tracer (`tol_syscall-tracer`)

Trace syscalls of a process and return the call path with timings.

- Input: `sch_tol_syscall-tracer_in`
- Output: `sch_tol_syscall-tracer_out`
- Scopes: host:execute
- Requires approval: true
- Availability: unavailable

### Memory profiler (`tol_memory-profiler`)

Profile allocation and resident memory of a workload over time.

- Input: `sch_tol_memory-profiler_in`
- Output: `sch_tol_memory-profiler_out`
- Scopes: host:execute
- Requires approval: true
- Availability: unavailable

### Disk analyser (`tol_disk-analyzer`)

Report filesystem usage, inode pressure and IO latency by path.

- Input: `sch_tol_disk-analyzer_in`
- Output: `sch_tol_disk-analyzer_out`
- Scopes: host:read
- Requires approval: false
- Availability: unavailable

### VM image builder (`tol_vm-image-builder`)

Build a reproducible host or VM image from a declared recipe and return its digest.

- Input: `sch_tol_vm-image-builder_in`
- Output: `sch_tol_vm-image-builder_out`
- Scopes: infrastructure:write
- Requires approval: true
- Availability: unavailable

### Dataset sampler (`tol_dataset-sampler`)

Draw a reproducible sample from a dataset with a recorded sampling rule.

- Input: `sch_tol_dataset-sampler_in`
- Output: `sch_tol_dataset-sampler_out`
- Scopes: data:read
- Requires approval: false
- Availability: unavailable

### Embedding batch (`tol_embedding-batch`)

Embed a bounded batch of documents and return vectors with the model identity.

- Input: `sch_tol_embedding-batch_in`
- Output: `sch_tol_embedding-batch_out`
- Scopes: model:execute
- Requires approval: true
- Availability: unavailable

### Model evaluator (`tol_model-evaluator`)

Run a held-out evaluation set against a model and return per-slice metrics.

- Input: `sch_tol_model-evaluator_in`
- Output: `sch_tol_model-evaluator_out`
- Scopes: model:execute
- Requires approval: true
- Availability: unavailable

### Vector index (`tol_vector-index`)

Build or query a vector index and return ranked document ids with scores.

- Input: `sch_tol_vector-index_in`
- Output: `sch_tol_vector-index_out`
- Scopes: data:write
- Requires approval: false
- Availability: unavailable

### Query planner (`tol_query-planner`)

Explain a query plan and return estimated cost, scans and suggested indexes.

- Input: `sch_tol_query-planner_in`
- Output: `sch_tol_query-planner_out`
- Scopes: data:read
- Requires approval: false
- Availability: unavailable

### Schema migrator (`tol_schema-migrator`)

Apply or dry-run a schema migration and return the plan and applied diff.

- Input: `sch_tol_schema-migrator_in`
- Output: `sch_tol_schema-migrator_out`
- Scopes: data:write
- Requires approval: true
- Availability: unavailable

### Load generator (`tol_load-generator`)

Drive a declared traffic scenario and return latency percentiles and error rates.

- Input: `sch_tol_load-generator_in`
- Output: `sch_tol_load-generator_out`
- Scopes: network:execute
- Requires approval: true
- Availability: unavailable

### Broker inspector (`tol_broker-inspector`)

Inspect queue depth, lag, consumer groups and dead letters.

- Input: `sch_tol_broker-inspector_in`
- Output: `sch_tol_broker-inspector_out`
- Scopes: infrastructure:read
- Requires approval: false
- Availability: unavailable

### API contract checker (`tol_api-contract-checker`)

Compare live routes against the declared contract and report drift.

- Input: `sch_tol_api-contract-checker_in`
- Output: `sch_tol_api-contract-checker_out`
- Scopes: network:read
- Requires approval: true
- Availability: unavailable

### Browser runner (`tol_browser-runner`)

Render a route in a real browser at given viewports and return screenshots and console errors.

- Input: `sch_tol_browser-runner_in`
- Output: `sch_tol_browser-runner_out`
- Scopes: network:execute
- Requires approval: true
- Availability: unavailable

### Lighthouse runner (`tol_lighthouse-runner`)

Measure performance and accessibility scores with the underlying metrics.

- Input: `sch_tol_lighthouse-runner_in`
- Output: `sch_tol_lighthouse-runner_out`
- Scopes: network:execute
- Requires approval: true
- Availability: unavailable

### Accessibility scanner (`tol_a11y-scanner`)

Scan a rendered page for WCAG violations with selectors and criteria.

- Input: `sch_tol_a11y-scanner_in`
- Output: `sch_tol_a11y-scanner_out`
- Scopes: network:execute
- Requires approval: false
- Availability: unavailable

### Bundle analyser (`tol_bundle-analyzer`)

Report bundle size, composition and delta against the recorded baseline.

- Input: `sch_tol_bundle-analyzer_in`
- Output: `sch_tol_bundle-analyzer_out`
- Scopes: workspace:execute
- Requires approval: true
- Availability: unavailable

### Container builder (`tol_container-builder`)

Build a digest-pinned container image from a Dockerfile and return the image digest.

- Input: `sch_tol_container-builder_in`
- Output: `sch_tol_container-builder_out`
- Scopes: infrastructure:write
- Requires approval: true
- Availability: unavailable

### Kubernetes manifest linter (`tol_k8s-linter`)

Validate manifests for schema errors, missing probes, resources and unsafe defaults.

- Input: `sch_tol_k8s-linter_in`
- Output: `sch_tol_k8s-linter_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: unavailable

### Deployment verifier (`tol_deploy-verifier`)

Verify a deployed release: artifact digest, health signals and rollback readiness.

- Input: `sch_tol_deploy-verifier_in`
- Output: `sch_tol_deploy-verifier_out`
- Scopes: infrastructure:read
- Requires approval: true
- Availability: unavailable

### Secret scanner (`tol_secret-scanner`)

Detect credentials and high-entropy strings in code and history without printing them.

- Input: `sch_tol_secret-scanner_in`
- Output: `sch_tol_secret-scanner_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: unavailable

### Dependency auditor (`tol_dependency-auditor`)

Map declared dependencies to advisories and licences for the resolved versions.

- Input: `sch_tol_dependency-auditor_in`
- Output: `sch_tol_dependency-auditor_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: unavailable

### Fuzz runner (`tol_fuzz-runner`)

Fuzz a parser or endpoint with bounded inputs and return crashes with reproducers.

- Input: `sch_tol_fuzz-runner_in`
- Output: `sch_tol_fuzz-runner_out`
- Scopes: workspace:execute
- Requires approval: true
- Availability: unavailable

### Coverage reporter (`tol_coverage-reporter`)

Report what a test run covered and, explicitly, what it did not.

- Input: `sch_tol_coverage-reporter_in`
- Output: `sch_tol_coverage-reporter_out`
- Scopes: workspace:read
- Requires approval: false
- Availability: unavailable

### Log correlator (`tol_log-correlator`)

Correlate logs and traces by request id across services within a time window.

- Input: `sch_tol_log-correlator_in`
- Output: `sch_tol_log-correlator_out`
- Scopes: infrastructure:read
- Requires approval: false
- Availability: unavailable
