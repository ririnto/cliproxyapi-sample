----------------------------- MODULE OAuthRoutes -----------------------------
EXTENDS Json, FiniteSets, Sequences

Source == "copilot/source"
Inputs == [fork : BOOLEAN,
           excluded : {<<>>, <<Source>>, <<"copilot/source-next">>, <<"*">>},
           peerDisabled : BOOLEAN,
           query : {"shared", Source, "missing"}]

Rows == JsonDeserialize("routes.json")
ASSUME {Rows[i].input : i \in DOMAIN Rows} = Inputs

VARIABLE row
Init == row \in {Rows[i] : i \in DOMAIN Rows}
Next == UNCHANGED row

Shared == row.input.query = "shared"
Exclusions == {row.input.excluded[i] : i \in DOMAIN row.input.excluded}
Visible == Shared \/ (row.input.fork /\ row.input.query = Source)
Enabled == Visible /\ Exclusions \cap {Source, "*"} = {}

Expected ==
    (IF Enabled THEN {[provider |-> "copilot", model |-> Source]} ELSE {})
    \cup (IF Shared /\ ~row.input.peerDisabled
          THEN {[provider |-> "claude", model |-> "fallback"]} ELSE {})

RoutesMatch ==
    /\ {row.output.routes[i] : i \in DOMAIN row.output.routes} = Expected
    /\ Len(row.output.routes) = Cardinality(Expected)

StatusMatches ==
    /\ row.code = (IF Cardinality(Expected) = 1 THEN 0 ELSE 1)
    /\ row.output.status = CASE Cardinality(Expected) = 2 -> "ambiguous"
                              [] Cardinality(Expected) = 1 -> "resolved"
                              [] OTHER -> IF Visible \/ row.input.query \in Exclusions
                                          THEN "disabled" ELSE "unknown"
=============================================================================
