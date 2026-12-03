# Meta App Review submission — draft materials

Prerequisite: Business Verification must show "Verified" in Business Manager
before submitting any of this. As of 2026-12-03: not verified, not started —
deliberately deferred until later. First check which Business Portfolio owns
the Meta app (App Dashboard → App Settings → Basic), since that's the one
that needs verifying; the account has several portfolios.

## Permissions to request

Request these three together in one App Review submission (Meta reviews a
submission as a whole, so bundling related permissions is normal):

1. **pages_read_engagement**
2. **pages_read_user_content**
3. **pages_manage_engagement**

## Use-case justification text (paste into the App Review form)

Each permission gets its own justification box. Use case: "Business
Asset Management" / "Manage Pages" depending on what the form offers —
pick whichever most closely matches "a tool that manages Facebook Pages on
behalf of clients."

---

**pages_read_engagement**

> Livali SMD is a social media management tool that lets Livali's agency
> staff (admins/editors) monitor engagement on Facebook Pages they manage
> on behalf of clients. This permission is used to read post-level
> engagement metrics (like counts, comment counts, share counts) for posts
> on a connected Page, so agency staff can see how each post is performing
> without leaving the dashboard. Data is fetched on a backend schedule
> (every ~20 minutes) via a server-side sync job using the Page's granted
> access token, stored only in our own database scoped to the specific
> client/Page that granted access, and displayed only to the admin/editor
> users who manage that client's account. No engagement data is shared
> with third parties or used for advertising.

---

**pages_read_user_content**

> Livali SMD reads comments left by the public on posts belonging to a
> Page our client has connected, so the agency staff managing that Page
> can review and respond to audience comments in one place instead of
> switching to Facebook directly. Comment author name, comment text, and
> timestamp are synced into our database via a backend job using the
> Page's access token, and shown only to the admin/editor users
> responsible for that client's account within our dashboard. This data
> is never used for anything beyond displaying and enabling replies to
> the comment within our tool, and is not shared with third parties.

---

**pages_manage_engagement**

> Livali SMD lets the agency staff managing a connected Page reply
> directly to comments left on that Page's posts, from within our
> dashboard, rather than needing to switch to Facebook. When a user clicks
> "Reply" on a comment in our Inbox view and submits a message, our
> backend posts that reply to Facebook via the Graph API using the
> Page's access token, on behalf of the Page the user's agency manages.
> This is a direct, user-initiated action — the app never posts or
> moderates content automatically without a human clicking Reply.

## Screencast requirements (per Meta review docs)

- Use a **test user with an actual Page Admin role** on the Page being
  demonstrated — not your personal profile, not a Business Manager
  preview.
- Show the **full grant flow**: log into the app, click Connect, go
  through Meta's OAuth consent screen, approve the permissions, land back
  in the app.
- Then show **each permission actually being used** in the resulting UI:
  reading engagement counts, reading comment content, and posting a reply
  that appears back on the real Facebook Page.
- Do NOT show anything not covered by the requested permissions in the
  same video — mismatched screencasts (e.g. showing something the
  permission doesn't cover) are a common rejection reason.

**Known chicken-and-egg problem**: the Inbox/reply UI can't be *built and
proven working* until these permissions are actually granted (Standard
Access — what we have today — genuinely can't read engagement/comments
even for the app's own admin, confirmed by direct testing). Two ways
through this once verification clears:
1. Build the UI now assuming success (it's already designed, just
   blocked on the API calls) and record the screencast — the review is
   likely evaluated on whether the *flow* is correct and the calls are
   made properly, which Meta's reviewers can typically see server-side
   regardless of whether the sandboxed reviewer's account has data to
   show.
2. If Meta's current submission flow specifically requires a fully
   working demo before submission, contact Meta App Review support to ask
   how they want this handled given the permission is exactly what
   unblocks the feature being demoed — this is common enough that Meta
   support should have current guidance beyond what's crawlable here.

## Steps in the dashboard

1. App Dashboard → **App Review** → **Permissions and Features**.
2. Find each of the three permissions, click **Request Advanced Access**
   (or similar) on each.
3. Paste the justification text above into each one's form.
4. Upload the screencast (one video can usually cover multiple related
   permissions if it demonstrates each clearly).
5. Submit. Typical review time: 2–7 business days per permission; expect
   it to take longer for a first-time multi-permission submission.
