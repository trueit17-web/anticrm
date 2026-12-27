FROM alpine:3.20

RUN apk add --no-cache asterisk asterisk-srtp asterisk-sample-config lame

COPY entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
