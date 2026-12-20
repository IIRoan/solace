require ["variables", "editheader", "envelope", "relational", "comparator-i;ascii-numeric", "vnd.stalwart.expressions"];

# Only the authenticated system account may mark a local delivery.
deleteheader "X-Solace-System";
if allof (
    string :is "${env.authenticated_as}" "noreply@solace.onl",
    envelope :is "from" "noreply@solace.onl",
    envelope :domain :is "to" "solace.onl",
    header :count "eq" :comparator "i;ascii-numeric" "From" "1",
    address :count "eq" :comparator "i;ascii-numeric" "From" "1",
    address :is "From" "noreply@solace.onl"
) {
    addheader "X-Solace-System" "noreply";
}
