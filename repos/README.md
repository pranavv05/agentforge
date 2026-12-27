# Repositories for AgentForge

`docker compose up` mounts this folder at `/repos` in the container, and it is the only
folder a brownfield spec may point at. Clone the repositories you want specs to read here:

```bash
git clone https://github.com/you/your-app repos/your-app
```

Then create a spec with the repository path `/repos/your-app`. Everything else in this
folder is ignored by git.
