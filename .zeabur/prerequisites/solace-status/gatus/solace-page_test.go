package main

import (
	"fmt"
	"io"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/TwiN/gatus/v5/api"
	"github.com/TwiN/gatus/v5/config"
	"github.com/TwiN/gatus/v5/config/endpoint"
	"github.com/TwiN/gatus/v5/solace"
	"github.com/TwiN/gatus/v5/storage"
	"github.com/TwiN/gatus/v5/storage/store"
)

func TestSolacePage(t *testing.T) {
	cfg := &config.Config{Storage: &storage.Config{Type: storage.TypeSQLite, Path: filepath.Join(t.TempDir(), "gatus.db")}}
	if err := cfg.Storage.ValidateAndSetDefaults(); err != nil {
		t.Fatal(err)
	}
	if err := store.Initialize(cfg.Storage); err != nil {
		t.Fatal(err)
	}
	defer store.Get().Close()
	if err := solace.ConfirmOutages(cfg.Storage.Path); err != nil {
		t.Fatal(err)
	}
	begin := time.Now().UTC().Truncate(time.Hour).Add(-time.Hour)
	insert := func(name string, minute int, result endpoint.Result) {
		result.Timestamp = begin.Add(time.Duration(minute) * time.Minute)
		if err := store.Get().InsertEndpointResult(&endpoint.Endpoint{Name: name, Group: "Application"}, &result); err != nil {
			t.Fatal(err)
		}
	}
	ok := endpoint.Result{Success: true, HTTPStatus: 200, Duration: 40 * time.Millisecond, ConditionResults: []*endpoint.ConditionResult{{Condition: "[STATUS] == 200", Success: true}}}
	bad := endpoint.Result{HTTPStatus: 503, Duration: 80 * time.Millisecond, Errors: []string{"first", "second"}}
	insert("website", 1, ok)
	insert("website", 2, bad) // one failure is not an outage
	insert("website", 3, ok)
	insert("website", 4, bad)
	insert("website", 5, bad)
	insert("api-mail-jmap-private", 1, endpoint.Result{Success: true, HTTPStatus: 200, Duration: 1500 * time.Microsecond, ServerTimingMeasured: true})
	insert("api-mail-jmap-private", 2, endpoint.Result{Duration: 9 * time.Second})
	insert("api-mail-jmap", 1, ok)
	insert("api-mail-policy", 1, ok)
	insert("api-mail-key-expiry", 1, ok)

	router := api.New(cfg).Router()
	ask := func(method, path string) (int, string, string) {
		response, err := router.Test(httptest.NewRequest(method, path, nil))
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		return response.StatusCode, string(body), response.Header.Get("Location") + response.Header.Get("Content-Security-Policy")
	}
	from := begin.Unix()
	window := fmt.Sprintf("?from=%d&to=%d", from, from+3600)
	for _, test := range []struct {
		method, path string
		status       int
		has, not     []string
	}{
		{"GET", "/", 200, []string{"<title>"}, nil},
		{"GET", "/endpoints/application_website", 200, []string{"<title>"}, nil},
		{"GET", "//", 200, []string{"<title>"}, []string{".UI.Title"}},
		{"GET", "//endpoints/application_website", 200, []string{"<title>"}, nil},
		{"GET", "//api/v1/endpoints/application_api-mail-policy/statuses", 404, []string{"unknown endpoint"}, nil},
		{"GET", "/api/v1/endpoints/statuses?pageSize=100", 200, []string{"application_website"}, nil},
		{"GET", "/api/v1/endpoints/statuses?pageSize=101", 400, []string{"at most 100"}, nil},
		{"GET", "/Suites/x", 200, []string{"<title>"}, nil},
		{"GET", "/health", 200, []string{"UP"}, nil},
		{"GET", "/endpoints/application_api-mail-jmap", 302, nil, nil},
		{"GET", "/endpoints/application_api-mail-policy", 404, []string{"unknown endpoint"}, nil},
		{"GET", "/api/v1/endpoints/Application_api-mail%2Dpolicy/statuses", 404, []string{"unknown endpoint"}, nil},
		{"GET", "/API/v1/endpoints/application_api-mail-key-expiry/health/badge.svg", 404, []string{"unknown endpoint"}, nil},
		{"GET", "/timeline/application_api-mail-policy" + window, 404, []string{"unknown endpoint"}, nil},
		{"GET", "/timeline/application_nothing" + window, 404, []string{"unknown endpoint"}, nil},
		{"GET", "/timeline/application_website", 400, []string{"whole seconds"}, nil},
		{"GET", "/timeline/application_website" + window + "&step=60", 400, []string{"invalid endpoint, range or step"}, nil},
		{"GET", "/timeline/application_website" + window + "&tz=../etc/passwd", 400, []string{"unknown time zone"}, nil},
		{"GET", "/api/v1/endpoints/statuses", 200, []string{"application_website", "application_api-mail-jmap-private"}, []string{"policy", "expiry", `jmap"`}},
		{"GET", "/api/v1/endpoints/statuses/", 200, []string{"application_website"}, []string{"policy", "expiry", `jmap"`}},
		{"GET", "/api/v1/endpoints/application_website/statuses", 200, []string{fmt.Sprintf(`"confirmedStarts":[%d]`, begin.Add(4*time.Minute).UnixMilli())}, nil},
		{"GET", "/api/v1/endpoints/application_api-mail-jmap-private/statuses", 200, []string{`"confirmedStarts":[]`}, nil},
		{"GET", "/timeline/application_website" + window, 200, []string{
			fmt.Sprintf(`"buckets":[{"at":%d,"span":3600,"total":5,"ok":2,"ms":64}]`, from),
			`"ok":true,"ms":40,"status":200,"errors":[],"conditions":[["[STATUS] == 200",true]]`,
			`"ok":false,"ms":80,"status":503,"errors":["first","second"],"conditions":[]`,
			fmt.Sprintf(`"checksSince":%d`, begin.Add(time.Minute).UnixMilli()),
		}, nil},
		{"GET", "/timeline/application_api-mail-jmap-private" + window, 200, []string{`"total":2,"ok":1,"samples":1,"ms":1.5}`, `"ok":false,"ms":null`}, nil},
		{"GET", fmt.Sprintf("/timeline/application_website?from=%d&to=%d&step=86400&tz=Europe/Amsterdam", from-7*86400, from+3600), 200, []string{`"span":86400`}, []string{"checks"}},
	} {
		status, body, _ := ask(test.method, test.path)
		if status != test.status {
			t.Errorf("%s: expected %d, got %d: %.200s", test.path, test.status, status, body)
		}
		for _, text := range test.has {
			if !strings.Contains(body, text) {
				t.Errorf("%s: expected %s in %.600s", test.path, text, body)
			}
		}
		for _, text := range test.not {
			if strings.Contains(body, text) {
				t.Errorf("%s: did not expect %s in %.600s", test.path, text, body)
			}
		}
	}
	if _, body, policy := ask("HEAD", "/"); body != "" || !strings.Contains(policy, "default-src 'none'") {
		t.Errorf("expected only headers for HEAD, got %.100s and %s", body, policy)
	}
	if _, _, location := ask("GET", "/endpoints/application_api-mail-jmap"); location != "/endpoints/application_api-mail-jmap-private" {
		t.Errorf("unexpected redirect to %s", location)
	}
}
