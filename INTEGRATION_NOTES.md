# Integration notes for the current Chalkline `index.html`

The live repository currently contains a single-file app (`index.html`). This module is designed for incremental modularisation: notification logic lives in `js/notifications.js`, notification styles live in `css/notifications.css`, and the rest of the app remains untouched.

Do **not** apply these edits until the module files have been uploaded and the test page passes.

## 1. Load the notification stylesheet

Inside `<head>`, after the existing font stylesheet, add:

```html
<link rel="stylesheet" href="css/notifications.css">
```

## 2. Load the module script

Place this script tag after the Supabase CDN script and before the main inline application script:

```html
<script src="js/notifications.js"></script>
```

## 3. Create the module instance

After the existing `const S = {...}` state declaration, add:

```js
const notificationModule = window.ChalklineNotifications.create({
  supabase: sb,
  state: S,
  helpers: { esc, ago },
  callbacks: {
    onChange: () => { S.an = 1; render(); },
    onError: (error) => toast(fe(error.message)),
    onOpenPost: (postId, withComments) => openPost(postId, withComments),
    onOpenProfile: (userId) => openProfile(userId),
    onOpenAnnouncement: async () => {
      S.tab = 'forum';
      S.fsub = 'ann';
      S.single = null;
      S.pview = null;
      render();
      await loadForum();
    },
    onOpenPlatformUpdate: async () => {
      S.tab = 'edu';
      S.single = null;
      S.pview = null;
      render();
      await loadEdu();
    },
    markAllReadRpc: () => sb.rpc('mark_notifications_read')
  }
});
```

The callbacks reference existing function declarations in `index.html`; they do not create new versions of those functions.

## 4. Replace the notification view

Replace the current `alertV()` body with:

```js
function alertV(){ return notificationModule.render(); }
```

## 5. Replace notification loading

Replace the current `loadNotes()` body with:

```js
async function loadNotes(){
  await notificationModule.load(200);
  S.an = 1;
  render();
}
```

In `enter0()`, after `S.notes = n.data || [];`, replace `await nameActors()` with:

```js
await notificationModule.hydrate(S.notes);
```

## 6. Add two click actions

Inside the existing delegated click handler's `switch(a)`, add:

```js
case 'notif-filter':
  notificationModule.setFilter(id);
  break;
case 'notif-open':
  await notificationModule.openGroup(id);
  break;
```

## 7. Keep the existing Read all button

Replace the current `readall` case with:

```js
case 'readall':
  await notificationModule.markAllRead();
  break;
```

## 8. Update automatic refresh

Inside `autoRefresh()`, replace the current notifications fetch/nameActors block with:

```js
await notificationModule.refreshIfChanged();
```

Keep the existing feed-refresh code below it unchanged.

## Notes on current database behaviour

- Likes are grouped by `post_id`.
- Top-level comments are grouped by `post_id`.
- Replies are grouped by their resolved comment-thread root.
- Follows remain individual cards.
- Announcement and platform notifications remain individual cards.
- Duplicate reply rows from the two existing triggers are deduplicated only when a matching row has the same actor, post and timestamp and one copy has `comment_id` while the other does not.
- Replies without enough comment information are deliberately kept separate; the module will not guess which conversation they belong to.
- Mentions can be filtered when a `mention` notification type is generated. The current database sample contained no mention rows.
- My Campus uses the notification institution or the actor profile's `institution_id` and compares it with the signed-in student's institution.
- Profile pictures are read from `profiles.avatar_url`.

No SQL needs to be run for this frontend module.
