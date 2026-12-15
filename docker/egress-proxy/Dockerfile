# syntax=docker/dockerfile:1
FROM alpine:3.21

RUN apk add --no-cache squid \
  && install -d -o squid -g squid /var/cache/squid /var/log/squid /run/squid

COPY docker/egress-proxy/squid.conf /etc/squid/squid.conf

USER squid
EXPOSE 3128

CMD ["squid", "-N", "-f", "/etc/squid/squid.conf"]
