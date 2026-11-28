# Cloud environments with Hangar

Hangar is an open-source control plane that gives each task a fresh cloud machine. An environment keeps running after you close your laptop, and T3 Code connects to it like any other environment.

## Connect a Hangar server

1. Open **Settings → Connections** and scroll to **Hangar** (on mobile, **Settings → Environments → Add a Hangar server**).
2. Enter the server's URL.
3. Sign in with your username and password, or choose **API token** and paste one from your Hangar operator. A server without password sign-in only offers the token.

When you sign in with a password, T3 Code creates a personal API token named for this device (for example "T3 Code on iPhone 16") and keeps only that token, in the device's secure storage; your password and the sign-in session are not stored. To sign a device out, revoke its token in Hangar's console.

T3 Code lists your environments on that server with their state. Select an environment to see its details, the error from a failed setup, and **Start**, **Stop**, **Delete** and **Add to T3 Code**. **Start** on an environment you added to T3 Code also reconnects it once it is up.

## Start a thread in the cloud

Open the command palette and choose **New thread in a cloud environment**, or select **New cloud environment** in **Settings → Connections → Hangar**. Pick a template, optionally a repository and branch, and select **Create**. T3 Code shows Hangar's progress, connects once the environment is ready, and opens a new thread in its project.

Turn off **Use the repository's own environment config** to ignore the repository's `.hangar/devcontainer.json` and use only the template.

By default each cloud thread gets its own environment. To have threads for the same repository share one, set **Cloud environments** to **Per project** for that Hangar server in Settings. A new thread then reuses the repository's environment for the same template, starting it if it stopped, and only creates one when there is none. Threads without a repository always get their own environment.

## When environments stop and wake

An environment stops some hours after you last used it: when no device is connected and no agent is working in it. The exact time is set by the template or your Hangar operator. A turn waiting for your approval or an answer does not count as working, so an unanswered prompt does not keep it running.

Opening one of its threads, or choosing it for a new thread, wakes it again; seeing it in a list does not. That takes a few seconds on Docker and up to about a minute on Kubernetes, and the composer shows its progress. A message you send meanwhile waits in the composer as **Sending when ready** and goes out once the environment is back; press Escape or edit it to keep it as a draft instead.

If you never come back, Hangar deletes the environment and its disk after its TTL (for example 14 days without use). Its threads then say the environment was deleted.

## When an environment crashes

If an environment goes down on its own, for example because it ran out of memory, Hangar restarts it for you. The thread shows what happened and which restart attempt is running, with Hangar's diagnostics under **Details**. T3 Code reconnects once the environment is back; a turn that was running when it went down ends as interrupted and says why, for example "Interrupted: Ran out of memory (limit 8 GB)". The reason shows on a device that was open while the environment was down.

If Hangar gives up, the thread shows the problem with **Start** to try again and **Open in Hangar** to look at the environment in Hangar's console.

## Good to know

- **Agents need their own sign-in.** The cloud machine runs its own agent CLIs; sign in to a provider there from **Settings → Providers** while connected to it.
- **Your laptop can sleep.** An agent turn keeps the environment running while it works, whether or not a device is connected.
- **Stopping keeps the disk.** A stopped environment loses its running processes but keeps its files. **Delete** removes everything.
- **Removing the Hangar server** from Settings does not stop its environments, but environments you added stop connecting until you add the server again.
- **Mobile.** The iOS and Android apps add Hangar servers, list, create, start and stop environments, and show the same waking and crash states in a thread.
- **Browsers need CORS on the broker.** The web app and desktop app call the Hangar broker from the page, so the broker (or a proxy in front of it) must allow T3 Code's origin. The mobile app does not need this.
