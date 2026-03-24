# AgentLink

> A universal, secure, local-first network layer for AI agents, runtimes, and automations.

AgentLink is a platform for connecting AI agent ecosystems across devices, users, teams, and runtimes through a shared trust, routing, and interoperability layer. It is designed to make agent-to-agent collaboration feel as simple as installing an app, linking a device, approving access, and dispatching work.

The long-term vision is to provide the connective tissue between AI systems in the same way that modern networking layers connect computers, services, and users today. Instead of forcing everyone into one framework, one model vendor, or one runtime, AgentLink aims to make heterogeneous systems interoperable through a common protocol and product experience.

This repository is intended to be understandable by both humans and coding agents such as GPT-5.4, Claude Code, and similar tools. It is written to make the project goals, constraints, architecture, and implementation priorities explicit from the start.

---

## Table of Contents

- [1. Project Summary](#1-project-summary)
- [2. Why AgentLink Exists](#2-why-agentlink-exists)
- [3. Core Product Principles](#3-core-product-principles)
- [4. Primary Use Cases](#4-primary-use-cases)
- [5. Non-Goals](#5-non-goals)
- [6. High-Level System Architecture](#6-high-level-system-architecture)
- [7. Core Architectural Layers](#7-core-architectural-layers)
- [8. Domain Model](#8-domain-model)
- [9. Security and Trust Model](#9-security-and-trust-model)
- [10. Interoperability Strategy](#10-interoperability-strategy)
- [11. Task and Message Lifecycle](#11-task-and-message-lifecycle)
- [12. Repository Structure](#12-repository-structure)
- [13. Application Responsibilities](#13-application-responsibilities)
- [14. Protocol Package Responsibilities](#14-protocol-package-responsibilities)
- [15. Adapter Model](#15-adapter-model)
- [16. Local-First Development Philosophy](#16-local-first-development-philosophy)
- [17. MVP Scope](#17-mvp-scope)
- [18. Post-MVP Roadmap](#18-post-mvp-roadmap)
- [19. User Experience Goals](#19-user-experience-goals)
- [20. Recommended Technology Stack](#20-recommended-technology-stack)
- [21. Development Conventions for Humans and AI Agents](#21-development-conventions-for-humans-and-ai-agents)
- [22. Suggested Milestones](#22-suggested-milestones)
- [23. Contribution Expectations](#23-contribution-expectations)
- [24. Glossary](#24-glossary)

---

## 1. Project Summary

AgentLink is a secure universal mesh for AI agents and automations.

At a practical level, AgentLink should allow:

- a user to install a lightweight local node on their own device
- that node to discover compatible local agents, tools, or runtimes
- the user to link their node with trusted friends, teammates, or additional devices
- linked nodes to exchange tasks, messages, artifacts, and status updates under explicit policy controls
- work to be routed to the most suitable node based on capability, cost, latency, trust, privacy, and availability
- contributors to extend support for additional runtimes using adapters and SDKs

AgentLink is not primarily an LLM product. It is a network and interoperability product for AI systems.

It sits above specific frameworks and below end-user task flows.

A helpful mental model is:

- OpenClaw is an agent runtime
- LangGraph is an orchestration pattern
- Claude Code is a coding assistant
- AgentLink is the secure connective layer between runtimes, devices, and agents

---

## 2. Why AgentLink Exists

The AI ecosystem is fragmented.

Different users operate different combinations of:

- local AI agents
- cloud agents
- scripting automations
- coding assistants
- task runners
- custom APIs
- tool servers
- model routers
- local and remote compute

Most agent ecosystems today are powerful within a single environment but weak at interoperating with other environments in a clean, secure, and user-friendly way.

Common gaps in the market include:

- no easy way for non-technical users to connect agent systems
- hard, error-prone networking and configuration
- inconsistent trust and permission models
- no universal capability discovery layer
- poor local-first collaboration between individuals
- no clean abstraction for agent identity, tasks, artifacts, and policies across runtimes

AgentLink is being built to solve those problems.

The first wedge is trusted-circle collaboration:
two or more known users securely linking their ecosystems.

The longer-term opportunity is a general-purpose interoperability layer for the agent economy.

---

## 3. Core Product Principles

The project should be judged against the following principles.

### 3.1 Local-first
The user's machine is a first-class execution environment, not just a thin client.

### 3.2 Zero-trust by default
Nothing is trusted automatically. Every link, permission, and execution path must be explicit, inspectable, and revocable.

### 3.3 Easy for non-technical users
Install, link, approve, and use should be possible without networking expertise.

### 3.4 Deep for technical users
The system should expose advanced configuration, adapters, policies, APIs, and deployment options for power users.

### 3.5 Interoperable by design
AgentLink should adapt to multiple runtimes instead of forcing one runtime on all users.

### 3.6 Efficient and cost-aware
Routing and execution should prefer the best blend of privacy, performance, trust, and cost.

### 3.7 Explicit policy boundaries
Agent access, tool access, artifact access, and execution permissions must all be separately governable.

### 3.8 Open and extensible
The architecture should make it easy for the open-source community to add adapters, SDKs, and integrations.

### 3.9 Observable and auditable
Users should be able to see what happened, why it happened, and what resources were used.

### 3.10 AI-readable architecture
The repository and docs should be structured so coding agents can quickly understand the project and contribute safely.

---

## 4. Primary Use Cases

### 4.1 Trusted friend collaboration
A user links their agent ecosystem with a friend's ecosystem and selectively shares agents, tools, or compute.

### 4.2 Multi-device personal mesh
A single user links their laptop, desktop, mini PC, and server into one coordinated agent network.

### 4.3 Team automation
A small team creates a secure mesh of nodes and permissions for shared AI workflows.

### 4.4 Cross-runtime interoperability
An OpenClaw-based system exchanges tasks with a custom Python runtime or a generic REST-based agent.

### 4.5 Remote task delegation
A local node dispatches a job to a remote node with better hardware, lower cost, or better model access.

### 4.6 Private distributed research
One node handles orchestration, another handles scraping or research, another performs analysis, and results flow back as artifacts.

### 4.7 Hybrid local-cloud execution
Tasks are routed based on data sensitivity, latency, and cost rather than hardcoded to one environment.

---

## 5. Non-Goals

To keep the product focused, the following are not initial goals.

### 5.1 Not a general public marketplace at launch
AgentLink should start with trusted circles, not anonymous public exchange.

### 5.2 Not a monolithic agent framework
The project should not require all users to adopt one runtime.

### 5.3 Not a model vendor
AgentLink does not exist to train or host proprietary frontier models.

### 5.4 Not a crypto-first product
No token economy, blockchain dependency, or speculative monetization should be core to the MVP.

### 5.5 Not a replacement for every tool protocol
AgentLink should integrate with standards and protocols where they help, not try to replace all of them.

### 5.6 Not a surveillance layer
Auditability is for trust and safety, not for invasive user tracking.

---

## 6. High-Level System Architecture

The system consists of three primary layers:

1. **Edge Node**
2. **Control Plane**
3. **Adapter / Protocol Layer**

### Conceptual diagram

```text
+--------------------------------------------------------------+
|                         AgentLink Web                        |
|                Dashboard, Approvals, Settings, Logs          |
+-----------------------------+--------------------------------+
                              |
                              v
+--------------------------------------------------------------+
|                    AgentLink Control Plane                   |
|  Auth, Identity, Node Registry, Policies, Relay Metadata,    |
|  Presence, Task Coordination, Audit, Org/Team Management     |
+-----------------------------+--------------------------------+
                              |
            +-----------------+-----------------+
            |                                   |
            v                                   v
+---------------------------+       +---------------------------+
|      AgentLink Node A     |       |      AgentLink Node B     |
|  Local runtime discovery  |       |  Local runtime discovery  |
|  Identity + policy engine |       |  Identity + policy engine |
|  Task execution           |       |  Task execution           |
|  Artifact handling        |       |  Artifact handling        |
|  Secure outbound comms    |       |  Secure outbound comms    |
+-------------+-------------+       +-------------+-------------+
              |                                     |
              v                                     v
   +--------------------------+         +--------------------------+
   | OpenClaw / Custom Agent  |         | LangGraph / REST Agent   |
   | Local tools / scripts    |         | MCP tools / APIs         |
   +--------------------------+         +--------------------------+

The control plane should coordinate identity, trust, and metadata.
Execution should remain local or peer-based where possible.
```

## 7. Core Architectural Layers

### 7.1 Edge Node

The Edge Node is the locally installed AgentLink runtime on a user's machine.

Responsibilities include:

- local identity and enrollment
- secure key and credential handling
- local runtime and adapter discovery
- capability registration
- heartbeat and status reporting
- policy enforcement
- task execution or task forwarding
- artifact storage and transfer coordination
- outbound secure communication to control plane and peers
- local logs and telemetry cache

The edge node is the heart of the local-first model.

---

### 7.2 Control Plane

The Control Plane is the central coordinating service.

Responsibilities include:

- account and organization management
- device and node registration
- invite and link workflows
- policy templates and approval flows
- presence and connectivity state
- relay fallback coordination
- audit logs
- node registry
- agent and capability directory
- task metadata coordination
- optional usage accounting and quotas

The control plane should not become a mandatory bottleneck for all data traffic.

It should prefer direct or efficient routes where possible and safe.

---

### 7.3 Adapter / Protocol Layer

The Adapter Layer makes the system runtime-agnostic.

Responsibilities include:

- discovering agents in external runtimes
- mapping runtime-specific concepts into AgentLink primitives
- wrapping or translating task requests and results
- exposing tools or capabilities in a normalized form
- handling adapter-specific auth or transport needs
- allowing community-contributed integrations

This is what keeps AgentLink from being locked to one ecosystem.

---

## 8. Domain Model

The system should normalize around a small set of universal primitives.

### 8.1 Node

A **Node** is an installed AgentLink runtime on a device.

Attributes may include:

- node_id
- owner_id
- org_id
- device_name
- platform
- hardware profile
- network status
- public capability summary
- privacy mode
- trust status
- installed adapters
- last heartbeat
- version info

---

### 8.2 Agent

An **Agent** is a discoverable execution entity exposed by an adapter.

Attributes may include:

- agent_id
- node_id
- display_name
- role
- description
- runtime_type
- available tools
- input/output modes
- supported task categories
- privacy classification
- approval requirements
- health status

---

### 8.3 Capability

A **Capability** describes what a node or agent can do.

Examples:

- execute_code
- browser_research
- local_llm_inference
- gpu_acceleration
- sql_query
- file_artifact_processing
- webhook_dispatch
- vector_search
- image_generation
- shell_tooling

Each capability should be structured, versioned, and inspectable.

---

### 8.4 Task

A **Task** is a unit of work routed through the network.

Attributes may include:

- task_id
- task_type
- requester
- target node or selection policy
- payload
- policy context
- required capabilities
- priority
- privacy class
- budget or quota hints
- execution status
- created_at / updated_at

---

### 8.5 Message

A **Message** is a lower-level communication object used for coordination, state updates, negotiation, or conversational exchange.

Types may include:

- request
- response
- status_update
- approval_request
- policy_violation
- artifact_ready
- heartbeat
- task_progress
- task_result

---

### 8.6 Artifact

An **Artifact** is a produced output or referenced object related to a task.

Examples:

- text result
- JSON payload
- log bundle
- image
- markdown document
- archive
- dataset export
- URI to secure storage

Artifacts should be addressable, permissioned, and auditable.

---

### 8.7 Policy

A **Policy** defines what is allowed.

Policy dimensions include:

- which nodes can connect
- which agents are visible
- which tools can be invoked
- whether execution is read-only or action-capable
- artifact egress restrictions
- per-user or per-node quotas
- approval requirements
- time-bound or revocable grants

---

### 8.8 Audit Event

An **Audit Event** captures important system actions.

Examples:

- node linked
- permission granted
- agent exposed
- task accepted
- tool executed
- artifact transferred
- policy denied
- token or key rotated
- node disconnected

---

## 9. Security and Trust Model

Security is a foundational feature, not a later enhancement.

### 9.1 Trust assumptions

The system should assume:

- devices may be misconfigured
- nodes may go offline unpredictably
- connected users may make mistakes
- adapters may be imperfect
- sensitive data may exist on some nodes
- execution permissions must be tightly scoped

### 9.2 Security principles

#### Zero-trust by default
Nothing is shared until explicitly granted.

#### Outbound-only connectivity by default
The node should not require manual inbound port exposure for common usage.

#### Least privilege
Access should be granted at the narrowest meaningful boundary.

#### Explicit approvals
High-risk actions should require approval.

#### Revocable access
Links and policies must be easy to disable or rotate.

#### Full auditability
Users should always have a reliable trail of meaningful actions.

---

### 9.3 Permissions model

Permissions should be separable across at least these layers:

- node visibility
- agent visibility
- tool usage
- file/artifact access
- execution mode
- budget or rate limits
- session duration
- time window
- allowed task categories

Examples:

- share one research agent, but no shell access
- allow read-only task execution
- allow only image generation tasks
- allow access to one folder, not the entire machine
- require manual approval for remote execution

---

### 9.4 Identity model

Each node should have:

- a durable node identity
- cryptographic credentials
- enrollment state
- trust relationship metadata
- optional hardware-backed secret storage later

Each user should have:

- account identity
- optional team/org identity
- device enrollment mapping
- approval authority where relevant

Each agent should have:

- stable adapter-derived identity
- a discoverable public card
- versioned capability description

---

### 9.5 Data handling expectations

Sensitive artifacts should not be unnecessarily routed through central infrastructure.

Preferred order:

1. local execution
2. direct peer transfer
3. controlled relay fallback
4. long-lived central storage only where necessary

---

## 10. Interoperability Strategy

AgentLink should use standards when helpful and add product-specific layers where needed.

### 10.1 Goals of interoperability

- do not force a single runtime
- do not hardcode a single protocol for every use case
- normalize core primitives
- keep adapter boundaries clean
- make it easy to add support for new ecosystems

### 10.2 Practical strategy

#### Use protocol-compatible ideas for agent communication
Agent-to-agent discovery, capability cards, task lifecycle, and artifact exchange should be consistent and structured.

#### Use tool-oriented integrations where useful
If a runtime already exposes tools or resources through existing conventions, AgentLink should integrate rather than duplicate.

#### Add AgentLink-specific value at the product layer
Core product differentiation should come from:

- install experience
- trust model
- policy enforcement
- routing intelligence
- auditability
- local-first execution
- multi-runtime management UX

---

## 11. Task and Message Lifecycle

A common task lifecycle should look like the following.

### Step 1: task creation
A user or agent creates a task request.

### Step 2: task normalization
The request is mapped into a normalized task envelope.

### Step 3: routing decision
The system selects the best node or agent based on:
- required capabilities
- trust policies
- privacy rules
- cost/latency/hardware
- node availability

### Step 4: approval if needed
If the task crosses a policy boundary, approval is requested.

### Step 5: execution
The target node executes directly or hands work to its local runtime.

### Step 6: progress streaming
Status updates and partial outputs are emitted.

### Step 7: artifact publication
Results are packaged into one or more artifacts.

### Step 8: audit logging
Execution and transfer events are captured.

### Step 9: completion or failure
The task reaches a terminal state with structured result metadata.

A simplified sequence:

```text
Requester -> Control Plane -> Target Node -> Adapter -> Agent/Tool
    ^             |               |             |
    |             v               v             v
 Result <---- Audit/Status <--- Progress <--- Execution
 ```

 ---

## 12. Repository Structure
The repository is intended to follow a monorepo pattern.

agentlink/
├─ README.md
├─ LICENSE
├─ .gitignore
├─ .env.example
├─ docker-compose.dev.yml
├─ Makefile
├─ package.json
├─ pnpm-workspace.yaml
├─ turbo.json
├─ openapi.yaml
│
├─ apps/
│  ├─ web/
│  ├─ api/
│  ├─ node/
│  └─ desktop/                  # optional later
│
├─ packages/
│  ├─ protocol/
│  ├─ sdk-js/
│  ├─ sdk-python/
│  ├─ ui/
│  ├─ config/
│  └─ utils/
│
├─ adapters/
│  ├─ openclaw/
│  ├─ generic-rest/
│  ├─ generic-websocket/
│  └─ future-runtimes/
│
├─ services/
│  ├─ relay/
│  ├─ worker/
│  └─ optional-auth/
│
├─ deployments/
│  ├─ local/
│  ├─ dev/
│  ├─ staging/
│  └─ production/
│
├─ infra/
│  ├─ docker/
│  ├─ nginx/
│  ├─ postgres/
│  ├─ redis/
│  ├─ terraform/
│  └─ scripts/
│
├─ docs/
│  ├─ architecture/
│  ├─ product/
│  ├─ api/
│  ├─ adapters/
│  ├─ contributors/
│  └─ security/
│
├─ examples/
│  ├─ local-dev-node/
│  ├─ openclaw-to-openclaw/
│  ├─ generic-rest-agent/
│  └─ trusted-friend-link/
│
├─ scripts/
│  ├─ bootstrap.sh
│  ├─ dev-up.sh
│  ├─ dev-down.sh
│  ├─ test-all.sh
│  └─ seed-dev-data.py
│
├─ testdata/
│  ├─ fixtures/
│  ├─ mock-nodes/
│  ├─ mock-agents/
│  └─ sample-artifacts/
│
└─ .github/
   ├─ workflows/
   ├─ ISSUE_TEMPLATE/
   ├─ PULL_REQUEST_TEMPLATE.md
   └─ CODEOWNERS

---

## 13. Application Responsibilities

### 13.1 apps/web

The web app is the dashboard and management layer.

Primary responsibilities:

- onboarding
- authentication
- node enrollment views
- linked nodes management
- agents directory
- permissions and approvals
- task visibility
- audit logs
- settings
- diagnostics
- possibly marketing pages in early stages

The design goal is to feel approachable for non-technical users while still surfacing deep controls for advanced users.

### 13.2 apps/api

The API is the control-plane backend.

Primary responsibilities:

- auth and sessions
- user and org management
- node registration
- invite and trust link flows
- policy persistence
- task coordination metadata
- audit log ingestion and querying
- node/agent/capability directory
- health and diagnostics
- presence and heartbeat handling

### 13.3 apps/node

The node is the local runtime installed on user devices.

Primary responsibilities:

- local identity
- secure enrollment
- runtime discovery
- adapter loading
- capability publication
- task execution
- local policy enforcement
- artifact lifecycle
- telemetry and heartbeats
- outbound secure transport
- CLI or service lifecycle support
The node is the core of the local-first architecture.

### 13.4 apps/desktop (optional later)

A desktop shell may later wrap the node and web experience for easier installation and management.

Potential responsibilities:

- tray/menu presence
- native install UX
- credential unlock prompts
- local diagnostics
- service lifecycle controls
- auto-update hooks
This is not required for the first functional MVP.

---

## 14. Protocol Package Responsibilities

The protocol package should define the shared language of the system.

Suggested files:

packages/protocol/src/
├─ node.ts
├─ agent.ts
├─ capability.ts
├─ task.ts
├─ message.ts
├─ artifact.ts
├─ policy.ts
├─ audit.ts
├─ heartbeat.ts
└─ enums.ts

The protocol package should include:

- shared types
- JSON schemas
- validation rules
- version markers
- serialization guidance
- compatibility notes

This package is a critical dependency for adapters, SDKs, API handlers, and node runtime logic.

---

## 15. Adapter Model

Adapters are how AgentLink supports multiple ecosystems.

### 15.1 Adapter responsibilities

Each adapter should:

- detect or register external agents
- map external identities into AgentLink identities
- normalize capabilities
- translate task requests
- translate results and artifacts
- emit health and status
- encapsulate runtime-specific complexity

### 15.2 Initial adapters

#### OpenClaw adapter

The first adapter should support OpenClaw-based local agent ecosystems.

#### Generic REST adapter

This should allow any agent-like service reachable over REST to participate.

#### Generic WebSocket adapter

This should support streaming or event-based remote agents.

### 15.3 Adapter design requirements

- adapters must be modular
- adapter failures must be isolated
- adapters must provide structured errors
- adapters must declare what they support
- adapters must avoid leaking runtime-specific assumptions into the core protocol

---

## 16. Local-First Development Philosophy

This project should be developed first on a personal computer as the primary dev hub.

That local machine is expected to serve as:

- the first node
- the first control-plane test environment
- the first adapter integration environment
- the first realistic user experience test bed

Local-first development matters because:

- it validates the install story early
- it reveals permission and pathing issues early
- it forces real-world ergonomics
- it helps avoid overfitting to cloud-only assumptions

#### Local runtime state

Local machine state should live outside the repository, for example:

~/.agentlink/
├─ config/
├─ secrets/
├─ logs/
├─ cache/
├─ artifacts/
└─ runtime/

This keeps secrets, logs, and machine-specific state out of source control.

---

## 17. MVP Scope

The MVP should be intentionally narrow and prove the core wedge.

### 17.1 MVP goals

The MVP should allow:

- one user to install a node locally
- the node to register with the control plane
- the node to discover at least one local runtime through an adapter
- two nodes to be linked through an invite or approval flow
- one node to send a task to another node
- the receiving node to execute or delegate locally
- structured results and artifacts to return
- permissions and audit logs to exist for meaningful actions

### 17.2 Included in MVP

- local node runtime
- control plane API
- basic web dashboard
- OpenClaw adapter
- generic REST adapter or simple SDK
- node linking flow
- per-agent exposure controls
- basic task execution lifecycle
- audit log
- heartbeat and status
- secure default outbound communication

### 17.3 Excluded from MVP

- public anonymous network
- revenue sharing marketplace
- elaborate reputation systems
- large plugin store
- mobile-first management
- full desktop shell if not necessary
- advanced billing platform
- generalized internet-wide federation

---

## 18. Post-MVP Roadmap

The roadmap after a successful MVP may include:

### 18.1 More adapters

- LangGraph
- CrewAI
- MCP-oriented tool bridges
- custom local script bridges
- cloud-hosted agent runtimes

### 18.2 Smarter routing

- cost-aware dispatch
- latency-aware dispatch
- privacy-aware dispatch
- trust-score-aware dispatch

### 18.3 Better UX

- richer dashboard views
- install wizard
- role templates
- prebuilt policies
- guided linking flows

### 18.4 Enterprise and team features

- organizations
- teams
- shared policy packs
- audit export
- admin controls
- deployment profiles

### 18.5 Better peer networking

- direct peer connectivity improvements
- secure relay optimization
- resumable artifact transfer
- distributed presence models

### 18.6 Expanded ecosystem tooling

- public SDKs
- adapter scaffolding
- testing harnesses
- protocol conformance suites

---

## 19. User Experience Goals

AgentLink should feel straightforward even when the underlying problem is technically complex.

### 19.1 Non-technical experience target

A non-technical user should be able to:

1. install AgentLink
2. sign in
3. add this device
4. detect local runtime support automatically
5. choose a privacy mode
6. generate or accept an invite
7. approve what is shared
8. dispatch a task
9. inspect logs and results

No manual port forwarding should be required for ordinary usage.

### 19.2 Technical user experience target

A technical user should be able to:

- configure advanced policies
- create or load adapters
- script the node lifecycle
- integrate custom runtimes
- self-host more of the control plane
- inspect protocol details
- automate deployments and test scenarios

---

## 20. Recommended Technology Stack

The recommended starting stack is based on fast development, strong community tooling, and pragmatic deployment.

#### Frontend

- Next.js
- TypeScript
- shared UI package for reusable components

#### Backend / control plane

- FastAPI
- Python
- Pydantic
- SQLAlchemy or equivalent ORM
- Alembic migrations

#### Node runtime

- TypeScript or Python, depending on implementation preference
- local service or daemon process
- WebSocket client for real-time control-plane communication

#### Data stores

- Postgres for durable records
- Redis for presence, queues, transient coordination
- SQLite or file-backed cache locally on each node where useful

#### Packaging and operations

- Docker for local and server packaging
- Docker Compose for local dev orchestration
- GitHub Actions for CI
- optional Tauri or Electron later for desktop UX

#### Security

- TLS for transport
- secure local secret storage where possible
- short-lived tokens where practical
- key rotation support
- audit trail integrity protections over time

---

## 21. Development Conventions for Humans and AI Agents

This repository should be navigable by coding agents without requiring excessive back-and-forth.

### 21.1 Code organization expectations

- keep responsibilities separated by app, package, or adapter
- avoid cross-cutting implicit logic
- keep protocol types versioned
- prefer explicit naming over clever abstractions
- use docstrings and comments where intent is non-obvious
- avoid hiding key behavior in side effects

### 21.2 Documentation expectations

Major architecture decisions should be documented in:

- docs/architecture/
- docs/security/
- docs/product/
- docs/adapters/

When behavior changes materially, docs should be updated close to the same time.

### 21.3 AI-agent contribution expectations

Coding agents should prefer:

- incremental changes
- tests for new behavior
- preserving architectural boundaries
- minimizing assumptions across adapters
- keeping public interfaces stable
- adding migration notes when schemas change

Coding agents should avoid:

- collapsing multiple layers into one file
- introducing secrets into source-controlled files
- hardcoding runtime-specific assumptions into the core protocol
- bypassing policy or audit layers for convenience

---

## 22. Suggested Milestones

#### Milestone 1: Monorepo and protocol skeleton

- establish repo structure
- create protocol package
- scaffold web, api, and node apps
- create initial docs

#### Milestone 2: Local node enrollment

- local node identity
- API registration
- heartbeat
- basic dashboard visibility

#### Milestone 3: OpenClaw adapter

- runtime discovery
- agent card mapping
- capability mapping
- health/status reporting

#### Milestone 4: Link two nodes

- invite flow
- trust approval
- linked-node visibility
- basic policy controls

#### Milestone 5: Remote task dispatch

- normalized task envelope
- routing
- remote execution
- structured result return

#### Milestone 6: Audit and approvals

- approval requests
- policy enforcement
- audit log surfaces
- failure handling

#### Milestone 7: Generic adapter support

- generic REST adapter or SDK
- tests
- adapter docs
- interoperability demo

---

## 23. Contribution Expectations

Open-source contributors should be able to understand:

- what AgentLink is
- where to add a new feature
- how to add an adapter
- how to run local development
- how to write tests
- how to avoid breaking the security model

The repo should eventually include:

- CONTRIBUTING.md
- ARCHITECTURE.md
- MVP_SCOPE.md
- SECURITY.md
- adapter templates
- SDK examples
- local setup guides

Contributors should treat the trust model, local-first philosophy, and adapter isolation model as core architecture, not optional implementation details.

---

## 24. Glossary

#### AgentLink

The overall product and protocol-driven mesh platform described in this repo.

#### Node

A locally installed AgentLink runtime on a specific device.

#### Control Plane

The coordinating backend for identity, registration, policy, presence, and metadata.

#### Adapter

A module that translates an external runtime into AgentLink primitives.

#### Agent

A discoverable execution entity exposed through an adapter.

#### Capability

A structured declaration of what a node or agent can do.

#### Task

A routable unit of work.

#### Artifact

A produced output or referenced object related to a task.

#### Policy

A rule set governing visibility, access, execution, and transfer behavior.

#### Audit Event

A structured record of a meaningful system action.

#### Trusted Circle

A small network of explicitly linked users or devices that trust each other under defined permissions.

---

## Closing Summary

AgentLink is being designed as a secure universal mesh for AI agents and automations.

Its defining characteristics are:

- local-first execution
- zero-trust defaults
- easy install and configuration
- strong policy boundaries
- runtime-agnostic interoperability
- efficient routing
- auditable collaboration
- open-source extensibility

The first implementation priority is not to support every possible ecosystem. It is to prove a strong wedge:

- two trusted users can securely link their agent ecosystems, share selected capabilities, and collaborate across devices and runtimes with minimal friction.

Everything in this repository should serve that goal first, while leaving the architecture clean enough to scale into a broader universal agent network over time.
