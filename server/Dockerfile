FROM node:22-alpine
WORKDIR /app
COPY server/schedule-service.cjs server/playback-profiles.cjs server/failure-log.cjs server/weekly-scheduler.cjs server/web-guide.cjs ./
COPY channels.json channels-memberships.json ./
COPY scripts/nostalgex-channel-filter.cjs ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
CMD ["node", "schedule-service.cjs"]
