// Package solace serves Solace's status page from inside Gatus, so that one small program does it all.
package solace

import (
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/TwiN/logr"
	"github.com/gofiber/fiber/v2"
)

const (
	userID      = 10001
	hour        = 3600
	day         = 24 * hour
	statusAPI   = "/api/v1/endpoints/"
	timelineAPI = "/timeline/"
	retiredJMAP = "application_api-mail-jmap"
	privateJMAP = "application_api-mail-jmap-private"
)

var (
	//go:embed status.html
	page []byte
	//go:embed confirmation.sql
	confirmation string

	internalKeys = []string{"application_api-mail-policy", "application_api-mail-key-expiry"}
	pageHeaders  = map[string]string{
		"Content-Type":  "text/html; charset=utf-8",
		"Cache-Control": "no-cache",
		"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
			"img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
		"Referrer-Policy":        "no-referrer",
		"X-Content-Type-Options": "nosniff",
	}
	oneStatus = regexp.MustCompile(`^/api/v1/endpoints/[^/]+/statuses$`)
	zoneName  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+){0,2}$`)
)

// Prepare takes over the volume, gives up root and sets what config.yaml reads from the environment.
func Prepare(data string) error {
	if os.Getuid() == 0 {
		if err := os.MkdirAll(data, 0o700); err != nil {
			return err
		}
		// An empty volume belongs to root.
		if err := filepath.WalkDir(data, func(path string, _ fs.DirEntry, err error) error {
			return errors.Join(err, os.Lchown(path, userID, userID))
		}); err != nil {
			return err
		}
		if err := errors.Join(syscall.Setgroups(nil), syscall.Setgid(userID), syscall.Setuid(userID)); err != nil {
			return err
		}
	}
	syscall.Umask(0o077)
	login := os.Getenv("prometheus_user") + ":" + os.Getenv("prometheus_password")
	if login == ":" {
		logr.Warn("prometheus_user and prometheus_password are not set, so the check of Stalwart's metrics will fail.")
	}
	if os.Getenv("DISCORD_WEBHOOK_URL") == "" {
		logr.Warn("DISCORD_WEBHOOK_URL is not set, so Discord gets no alerts.")
	}
	return os.Setenv("PROMETHEUS_BASIC_AUTH", base64.StdEncoding.EncodeToString([]byte(login)))
}

// ConfirmOutages adds the trigger that confirms an outage on the second failed check in a row.
func ConfirmOutages(path string) error {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return err
	}
	_, err = db.Exec(confirmation)
	return errors.Join(err, db.Close())
}

// Handler answers for the page and the timeline, and keeps internal checks out of Gatus's own answers.
func Handler(path string) fiber.Handler {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro&_pragma=busy_timeout(5000)")
	if err != nil {
		panic(err)
	}
	db.SetMaxOpenConns(1)
	db.SetConnMaxIdleTime(time.Minute)
	return func(c *fiber.Ctx) error {
		path, err := url.PathUnescape(c.Path())
		if err != nil {
			return fail(c, fiber.StatusBadRequest, "invalid path")
		}
		path = "/" + strings.TrimLeft(path, "/")
		public := strings.ToLower(path)
		for _, prefix := range []string{"/endpoints/", statusAPI, timelineAPI} {
			rest, found := strings.CutPrefix(public, prefix)
			if !found {
				continue
			}
			key, _, _ := strings.Cut(rest, "/")
			if slices.Contains(internalKeys, key) {
				return fail(c, fiber.StatusNotFound, "unknown endpoint")
			}
			if prefix == "/endpoints/" && key == retiredJMAP {
				return c.Redirect("/endpoints/" + privateJMAP)
			}
		}
		get := c.Method() == fiber.MethodGet
		// Gatus's own pages get the Solace page too, so its unthemed UI is never shown.
		if (get || c.Method() == fiber.MethodHead) && (public == "/" || strings.HasPrefix(public, "/endpoints/") || strings.HasPrefix(public, "/suites/")) {
			for name, value := range pageHeaders {
				c.Set(name, value)
			}
			return c.Send(page)
		}
		if get && strings.HasPrefix(public, timelineAPI) {
			return timeline(c, db, path[len(timelineAPI):])
		}
		// Gatus keeps every answer in memory, and the page asks for 30 checks at most.
		if c.QueryInt("pageSize") > 100 {
			return fail(c, fiber.StatusBadRequest, "pageSize is at most 100")
		}
		if err := c.Next(); err != nil || !get || c.Response().StatusCode() != fiber.StatusOK {
			return err
		}
		switch trimmed := strings.TrimRight(public, "/"); {
		case trimmed == statusAPI+"statuses":
			return hideInternal(c)
		case oneStatus.MatchString(trimmed):
			return addConfirmed(c, db)
		}
		return nil
	}
}

func fail(c *fiber.Ctx, status int, text string) error {
	c.Set("Cache-Control", "no-store")
	return c.Status(status).JSON(fiber.Map{"error": text})
}

func hideInternal(c *fiber.Ctx) error {
	var rows []json.RawMessage
	if err := json.Unmarshal(c.Response().Body(), &rows); err != nil {
		return err
	}
	var broken error
	rows = slices.DeleteFunc(rows, func(row json.RawMessage) bool {
		var status struct{ Key string }
		broken = errors.Join(broken, json.Unmarshal(row, &status))
		return status.Key == retiredJMAP || slices.Contains(internalKeys, status.Key)
	})
	if broken != nil {
		return broken
	}
	return c.JSON(rows)
}

func addConfirmed(c *fiber.Ctx, db *sql.DB) error {
	status := map[string]any{}
	if err := json.Unmarshal(c.Response().Body(), &status); err != nil {
		return err
	}
	rows, err := db.Query("SELECT event_timestamp FROM solace_confirmed_events c"+
		" JOIN endpoint_events e ON e.endpoint_event_id = c.event_id"+
		" JOIN endpoints USING (endpoint_id) WHERE endpoint_key = ? AND event_type = 'UNHEALTHY'", status["key"])
	if err != nil {
		return err
	}
	defer rows.Close()
	starts := []int64{}
	for rows.Next() {
		var at time.Time
		if err := rows.Scan(&at); err != nil {
			return err
		}
		starts = append(starts, at.UnixMilli())
	}
	status["confirmedStarts"] = starts
	return errors.Join(rows.Err(), c.JSON(status))
}

type bucket struct {
	At      int64    `json:"at"`
	Span    int64    `json:"span"`
	Total   int64    `json:"total"`
	OK      int64    `json:"ok"`
	Samples *int64   `json:"samples,omitempty"`
	MS      *float64 `json:"ms"`

	sum   float64
	count int64
}

type check struct {
	At         int64    `json:"at"`
	OK         bool     `json:"ok"`
	MS         *float64 `json:"ms"`
	Status     int      `json:"status"`
	Errors     []string `json:"errors"`
	Conditions [][2]any `json:"conditions"`

	id int64
}

type history struct {
	Buckets []*bucket `json:"buckets"`
	Checks  *[]*check `json:"checks,omitempty"`
	Since   *int64    `json:"checksSince,omitempty"`
}

func timeline(c *fiber.Ctx, db *sql.DB, key string) error {
	start, err1 := strconv.ParseInt(c.Query("from"), 10, 64)
	end, err2 := strconv.ParseInt(c.Query("to"), 10, 64)
	step, err3 := strconv.ParseInt(c.Query("step", strconv.Itoa(hour)), 10, 64)
	if errors.Join(err1, err2, err3) != nil {
		return fail(c, fiber.StatusBadRequest, "from, to and step must be whole seconds")
	}
	if key == "" || start < 0 || end <= start || end-start > 92*day || !slices.Contains([]int64{hour, 6 * hour, day}, step) {
		return fail(c, fiber.StatusBadRequest, "invalid endpoint, range or step")
	}
	var zone *time.Location
	if name := c.Query("tz"); name != "" {
		var err error
		if zone, err = time.LoadLocation(name); err != nil || !zoneName.MatchString(name) {
			return fail(c, fiber.StatusBadRequest, "unknown time zone")
		}
	}
	data, err := readHistory(db, key, start, end, step, zone)
	if errors.Is(err, sql.ErrNoRows) {
		return fail(c, fiber.StatusNotFound, "unknown endpoint")
	}
	if err != nil {
		logr.Errorf("[solace.timeline] %s", err.Error())
		return fail(c, fiber.StatusServiceUnavailable, "history unavailable")
	}
	c.Set("Cache-Control", "no-store")
	return c.JSON(data)
}

// each calls read for every row of a query.
func each(db *sql.DB, read func(*sql.Rows) error, query string, args ...any) error {
	rows, err := db.Query(query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := read(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

func privateMS(duration int64, status int, failures string) *float64 {
	if duration < 0 || status == 0 || strings.Contains(failures, "Server-Timing metric missing or invalid:") {
		return nil
	}
	ms := float64(duration) / 1e6
	return &ms
}

// readHistory gives uptime in buckets of step seconds (days start at midnight in zone), and single checks for two hours or less.
func readHistory(db *sql.DB, key string, start, end, step int64, zone *time.Location) (*history, error) {
	var id int64
	if err := db.QueryRow("SELECT endpoint_id FROM endpoints WHERE endpoint_key = ?", key).Scan(&id); err != nil {
		return nil, err
	}
	private := key == privateJMAP

	type uptime struct {
		at, total, ok, ms int64
		samples, ns       sql.NullInt64
	}
	var uptimes []uptime
	untimed := false
	if err := each(db, func(rows *sql.Rows) error {
		var u uptime
		err := rows.Scan(&u.at, &u.total, &u.ok, &u.ms, &u.samples, &u.ns)
		uptimes, untimed = append(uptimes, u), untimed || !u.samples.Valid
		return err
	}, "SELECT u.hour_unix_timestamp, total_executions, successful_executions, total_response_time, t.samples, t.total_ns"+
		" FROM endpoint_uptimes u LEFT JOIN solace_server_timings t USING (endpoint_id, hour_unix_timestamp)"+
		" WHERE endpoint_id = ? AND hour_unix_timestamp >= ? AND hour_unix_timestamp < ? ORDER BY hour_unix_timestamp",
		id, start-2*day, end+2*day); err != nil {
		return nil, err
	}

	// Hours from before the separate timings take them from the checks which are still there.
	kept := map[int64][2]int64{}
	if private && untimed {
		if err := each(db, func(rows *sql.Rows) error {
			var at time.Time
			var duration int64
			var status int
			var failures string
			if err := rows.Scan(&at, &duration, &status, &failures); err != nil {
				return err
			}
			if privateMS(duration, status, failures) != nil {
				begin := at.Unix() / hour * hour
				kept[begin] = [2]int64{kept[begin][0] + 1, kept[begin][1] + duration}
			}
			return nil
		}, "SELECT timestamp, duration, status, errors FROM endpoint_results WHERE endpoint_id = ?", id); err != nil {
			return nil, err
		}
	}

	data := &history{Buckets: []*bucket{}}
	buckets := map[int64]*bucket{}
	for i, u := range uptimes {
		span := int64(hour)
		if i+1 < len(uptimes) && uptimes[i+1].at-u.at >= 23*hour {
			span = day
		}
		if u.at+span <= start || u.at >= end {
			continue
		}
		begin, size := u.at-u.at%step, step
		if span > step {
			begin, size = u.at, span
		} else if step == day && zone != nil {
			year, month, date := time.Unix(u.at, 0).In(zone).Date()
			begin = time.Date(year, month, date, 0, 0, 0, 0, zone).Unix()
			size = time.Date(year, month, date+1, 0, 0, 0, 0, zone).Unix() - begin
		}
		b := buckets[begin]
		if b == nil {
			b = &bucket{At: begin, Span: size}
			buckets[begin] = b
			data.Buckets = append(data.Buckets, b)
		}
		b.Total += u.total
		b.OK += u.ok
		switch {
		case !private:
			b.sum, b.count = b.sum+float64(u.ms), b.count+u.total
		case u.samples.Valid:
			b.sum, b.count = b.sum+float64(u.ns.Int64)/1e6, b.count+u.samples.Int64
		default:
			b.sum, b.count = b.sum+float64(kept[u.at][1])/1e6, b.count+kept[u.at][0]
		}
	}
	slices.SortFunc(data.Buckets, func(a, b *bucket) int { return int(a.At - b.At) })
	for _, b := range data.Buckets {
		digits, mean := 1.0, 0.0
		if private {
			b.Samples, digits = &b.count, 1000
		}
		if b.count > 0 {
			mean = math.RoundToEven(b.sum/float64(b.count)*digits) / digits
		}
		if b.count > 0 || !private {
			b.MS = &mean
		}
	}
	if end-start > 2*hour {
		return data, nil
	}

	checks, byID := []*check{}, map[int64]*check{}
	if err := each(db, func(rows *sql.Rows) error {
		var at time.Time
		var duration int64
		var failures string
		found := &check{Errors: []string{}, Conditions: [][2]any{}}
		if err := rows.Scan(&found.id, &at, &found.OK, &duration, &found.Status, &failures); err != nil {
			return err
		}
		found.At = at.UnixMilli()
		if data.Since == nil || found.At < *data.Since {
			data.Since = &found.At
		}
		if found.At < start*1000 || found.At >= end*1000 {
			return nil
		}
		for _, text := range strings.Split(failures, "|~|") {
			if text != "" {
				found.Errors = append(found.Errors, text)
			}
		}
		if ms := float64(duration) / 1e6; private {
			found.MS = privateMS(duration, found.Status, failures)
		} else {
			found.MS = &ms
		}
		checks, byID[found.id] = append(checks, found), found
		return nil
	}, "SELECT endpoint_result_id, timestamp, success, duration, status, errors FROM endpoint_results WHERE endpoint_id = ?", id); err != nil {
		return nil, err
	}
	slices.SortStableFunc(checks, func(a, b *check) int { return int(a.At - b.At) })
	data.Checks = &checks
	if len(checks) == 0 {
		return data, nil
	}
	marks := make([]any, 0, len(checks))
	for _, found := range checks {
		marks = append(marks, found.id)
	}
	return data, each(db, func(rows *sql.Rows) error {
		var id int64
		var text string
		var ok bool
		err := rows.Scan(&id, &text, &ok)
		byID[id].Conditions = append(byID[id].Conditions, [2]any{text, ok})
		return err
	}, "SELECT endpoint_result_id, condition, success FROM endpoint_result_conditions WHERE endpoint_result_id IN (?"+
		strings.Repeat(",?", len(marks)-1)+") ORDER BY endpoint_result_condition_id", marks...)
}
