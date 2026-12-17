# CA certificates for self-hosted git servers

For a git server whose certificate comes from your own certificate authority: put the CA certificate
(PEM) in this directory and name it in `docker/.env`, for example

```
ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH=/run/git-ca/company-ca.pem
```

Only the git worker reads this directory, and it cannot write to it. Never put a private key here. Until
this directory existed such a file went into `docker/pki/`; move it, and change the path.
