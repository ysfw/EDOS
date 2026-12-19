package com.edos.common.constants;

public final class SecurityConstants {

    public static final String WS_TOKEN_PARAM = "token";
    public static final String BEARER_PREFIX = "Bearer ";
    public static final String BEARER_AUTH_SCHEME = "bearerAuth";
    public static final String CLAIM_EMAIL = "email";
    public static final String CLAIM_ROLE = "role";
    public static final String[] PUBLIC_ENDPOINTS = {
            "/api/auth/**",
            "/swagger-ui/**",
            "/swagger-ui.html",
            "/v3/api-docs/**"
    };

    private SecurityConstants() {}
}
