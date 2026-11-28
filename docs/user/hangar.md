# Cloud environments with Hangar

Hangar is an open-source control plane that gives each task a fresh cloud machine. An environment keeps running after you close your laptop, and T3 Code connects to it like any other environment.

## Connect a Hangar server

1. Open **Settings → Connections** and scroll to **Hangar** (on mobile, **Settings → Environments → Add a Hangar server**).
2. Enter the server's URL.
3. Sign in with your username and password, or choose **API token** and paste one from your Hangar operator. A server without password sign-in only offers the token.

When you sign in with a password, T3 Code creates a personal API token named for this device (for example "T3 Code on iPhone 16") and keeps only that token, in the device's secure storage; your password and the sign-in session are not stored. To sign a device out, revoke its token in Hangar's console.

The server's templates appear under it, each with what it is for.

## Start a thread in the cloud

Templates are where you choose to run, like a machine. In a new thread, open **Run on** (on mobile, **Environment**) and pick a template under **Cloud**. You can keep typing: the composer shows Hangar's progress while it creates or wakes the environment, and the thread moves there once it is ready. Sending waits until then. If it fails, the composer says why, with **Retry**, and the thread stays on the machine it was on; pick a machine in **Run on** to go back at any time.

The command palette's **New cloud thread** starts a thread with the template you used last, and each template in **Settings → Connections → Hangar** has **New thread**. A project with a Git remote is cloned in the environment; a thread without a repository starts there without a project.

By default each cloud thread gets its own environment. To have threads for the same repository share one, set **Cloud environments** to **Per project** for that Hangar server in Settings. Picking the same template for that repository then reuses its environment, starting it if it stopped.

The environment behind a cloud thread is not one of your machines: it is labelled by its template, such as "Cloud · default", and not listed in Settings. The thread's details show its instance, with **Stop** and **Open Hangar**; Hangar's console is where you manage instances. An instance you stop stays stopped until you press **Start** or send a message.

## When environments stop and wake

An environment stops some hours after you last used it: when no device is connected and no agent is working in it. The exact time is set by the template or your Hangar operator. A turn waiting for your approval or an answer does not count as working, so an unanswered prompt does not keep it running.

Opening one of its threads, or choosing it for a new thread, wakes it again; seeing it in a list does not. That takes a few seconds on Docker and up to about a minute on Kubernetes, and the composer shows its progress. A message you send meanwhile waits in the composer as **Sending when ready** and goes out once the environment is back; press Escape or edit it to keep it as a draft instead.

If you never come back, Hangar deletes the environment and its disk after its TTL (for example 14 days without use). T3 Code then forgets it, and a thread still open on it says its cloud environment was deleted.

## When an environment crashes

If an environment goes down on its own, for example because it ran out of memory, Hangar restarts it for you. The thread shows what happened and which restart attempt is running, with Hangar's diagnostics under **Details**. T3 Code reconnects once the environment is back; a turn that was running when it went down ends as interrupted and says why, for example "Interrupted: Ran out of memory (limit 8 GB)". The reason shows on a device that was open while the environment was down.

If Hangar gives up, the thread shows the problem with **Start** to try again and **Open in Hangar** to look at the environment in Hangar's console.

## Good to know

- **Agents need their own sign-in.** The cloud machine runs its own agent CLIs; sign in to a provider there from **Settings → Providers** while connected to it.
- **Your laptop can sleep.** An agent turn keeps the environment running while it works, whether or not a device is connected.
- **Stopping keeps the disk.** A stopped environment loses its running processes but keeps its files. Deleting it in Hangar removes everything.
- **Removing the Hangar server** from Settings does not stop its environments, but environments you added stop connecting until you add the server again.
- **Mobile.** The iOS and Android apps add Hangar servers, list their templates, pick one for a new thread, and show the same waking and crash states in a thread.
- **Browsers need CORS on the broker.** The web app and desktop app call the Hangar broker from the page, so the broker (or a proxy in front of it) must allow T3 Code's origin. The mobile app does not need this.
