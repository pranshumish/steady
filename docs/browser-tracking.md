# Browser tracking and verified tasks

## Connect once

1. Start the local backend and open **http://localhost:3000** in Chrome 120+.
2. Open **chrome://extensions**, enable Developer mode, and choose **Load unpacked**. Select this repository's `extension` directory. If already installed, click the extension's **Reload** button after updating the project. Approve Chrome's tabs/idle permissions if prompted.
3. Reload the Steady web page and sign in. The connection banner should offer **Connect & enable tracking**. Click it to pair this browser with the signed-in account and enable collection. Manual token pairing remains available in Preferences and the extension popup.
4. Open a normal HTTP/HTTPS site. The extension uploads observations on page/tab/window changes and on its approximately 30-second alarm. The dashboard refreshes every 15 seconds when visible, except while an unsaved form or older log page is open.

Once connected, it reconnects automatically with the saved browser credential. Tracking continues when the Steady tab is closed, while Chrome is open and the backend is reachable. It queues observations during temporary outages. It does not silently re-enable after you pause, revoke access, delete activity, remove permissions, or expire the 30-day credential. A different account needs a new connection.

A website cannot read other browser tabs by itself. The extension is required; opening only the dashboard will not log external sites. The bridge accepts only the exact `http://localhost:3000` origin. A different port or hostname requires updating the extension and server configuration together.

## Verify a 25-minute task

1. Add a task, enter **25** target minutes, and specify required domains, such as `leetcode.com, developer.mozilla.org`.
2. Start its focus session, then work in a foreground tab on those domains. Subdomains also match; lookalike suffixes do not.
3. Steady credits only uploaded **active** observations that overlap that task's unpaused work segments. Other websites, paused time, idle/locked observations, and unknown gaps do not count. No timer runs ahead of uploaded evidence.
4. The task shows verified time, target time, and time remaining. Session time goals and the overall task goal are shown separately. You can save a partial session and continue the same task later.
5. End the session, then complete the task once its total verified time reaches 25:00. The API rejects early completion even if a client changes its own timer. Delayed observations from before the session ended can still be credited.

Tasks without domains are explicitly manual timers. Domain rules and verified task targets are locked after the first session, preventing previously earned time from being reassigned to different requirements. Create a new task when the goal changes.

## What is recorded

The Activity log provides paginated, timestamped foreground-domain intervals, idle intervals, tab switches, browser labels, daily totals, and task progress. It is scoped to the signed-in account and its time zone. Only the foreground tab in a focused normal browser window is timed. It does not collect page text, titles, URL paths, query strings, keystrokes, incognito pages, browser-internal pages, localhost, or excluded domains. Exclusions and categories are available in the extension popup.

Chrome reports system idle after 60 seconds without input. The final unsent interval is conservatively marked idle when that transition is observed. Foreground/system activity is evidence of browser time, not proof of comprehension, task quality, or human attention. Passive video watching or reading without input can be treated as idle. Browser suspension or missed samples longer than 60 seconds leave a gap rather than invented time.

The offline queue retains at most 5,000 events for up to seven days; the oldest excess records are discarded. Pause discards unsent records immediately. Raw backend observations expire after 30 days. Merged verified session intervals/totals persist with the session so older task progress is retained; **Delete browser records** clears them as well as raw events and disables tracking. Existing completed-task history is retained, but deleted verification evidence is not recreated.

This is a local self-tracking tool, not an anti-cheat system. Browser observations come from the paired extension credential; a person deliberately modifying their extension or submitting fabricated events with that credential can falsify them.

## Verification

- `cd api && npm test`: metrics, SQL schema, domain verification, and mocked Chrome-worker regressions.
- `docker compose exec app npm run test:integration`: account isolation, workflow, consent, and reports.
- `docker compose exec app npm run test:tracking`: full verified-task lifecycle with PostgreSQL and MongoDB. Uses its own temporary account and deletes it afterward. The test backdates only its own work segment to exercise a full 25-minute block without waiting 25 minutes.
- Browser acceptance: connect, visit an allowed site, switch to an unrelated site, pause/resume, leave the browser, lock the machine, close/reopen Steady, temporarily stop/restart the backend, and verify the timeline and task progress. Automated mocked Chrome tests do not replace this real browser check.
