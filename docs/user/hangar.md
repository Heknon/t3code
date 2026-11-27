# Cloud environments with Hangar

Hangar is an open-source control plane that gives each task a fresh cloud machine. An environment keeps running after you close your laptop, and T3 Code connects to it like any other environment.

## Connect a Hangar server

1. Ask your Hangar operator for the server's URL and an API token.
2. Open **Settings → Connections**, scroll to **Hangar**, enter the URL and token, and select **Add**.

T3 Code lists your environments on that server with their state. Select an environment to see its details, the error from a failed setup, and **Start**, **Stop**, **Delete** and **Add to T3 Code**.

## Start a thread in the cloud

Open the command palette and choose **New thread in a cloud environment**, or select **New cloud environment** in **Settings → Connections → Hangar**. Pick a template, optionally a repository and branch, and select **Create**. T3 Code shows Hangar's progress, connects once the environment is ready, and opens a new thread in its project.

Turn off **Use the repository's own environment config** to ignore the repository's `.hangar/devcontainer.json` and use only the template.

## Good to know

- **Agents need their own sign-in.** The cloud machine runs its own agent CLIs; sign in to a provider there from **Settings → Providers** while connected to it.
- **Stopping keeps the disk.** A stopped environment loses its running processes but keeps its files. **Delete** removes everything.
- **Removing the Hangar server** from Settings does not stop its environments, but environments you added stop connecting until you add the server again.
- **Browsers need CORS on the broker.** The web app and desktop app call the Hangar broker from the page, so the broker (or a proxy in front of it) must allow T3 Code's origin. The mobile app does not need this.
