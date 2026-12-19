# PowerSync image with the production config baked in.
#
# Coolify runs `docker compose` inside a build container. Repo-file bind mounts
# are resolved by the host Docker daemon, which can leave the container with an
# empty directory instead of the config files. Baking them into the image avoids
# that class of failure entirely.
ARG POWERSYNC_IMAGE_TAG=1.28.3
FROM journeyapps/powersync-service:${POWERSYNC_IMAGE_TAG}

# The upstream image runs as the unprivileged `web` user; create /config as
# root, then hand the files back to that user.
USER root
RUN mkdir -p /config
COPY --chown=web:web powersync/service.prod.yaml /config/service.prod.yaml
COPY --chown=web:web powersync/sync-config.yaml /config/sync-config.yaml
USER web
