package com.edos.security;

import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.exceptions.TokenExpiredException;
import com.edos.common.constants.ApiRoutes;
import io.micrometer.core.instrument.MeterRegistry;
import com.edos.common.constants.Roles;
import com.edos.common.constants.SecurityConstants;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;

@Component
@RequiredArgsConstructor
public class JwtAuthFilter extends OncePerRequestFilter {

    private final JwtService jwtService;

    private final MeterRegistry meterRegistry;

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        boolean websocket = ApiRoutes.WS_ENDPOINT.equals(request.getServletPath());
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        String token = null;
        if (header != null && header.startsWith(SecurityConstants.BEARER_PREFIX)) {
            token = header.substring(SecurityConstants.BEARER_PREFIX.length());
        } else if (websocket && header == null) {
            token = request.getParameter(SecurityConstants.WS_TOKEN_PARAM);
        }

        if (websocket && (token == null || token.isBlank())) {
            reject(request, response, header == null ? "missing_token" : "invalid_jwt");
            return;
        }
        if (token != null) {
            try {
                AuthUser user = jwtService.verify(token);
                var auth = new UsernamePasswordAuthenticationToken(
                        user,
                        null,
                        List.of(new SimpleGrantedAuthority(Roles.ROLE_PREFIX + user.role()))
                );
                SecurityContextHolder.getContext().setAuthentication(auth);
            } catch (TokenExpiredException ignored) {
                SecurityContextHolder.clearContext();
                if (websocket) {
                    reject(request, response, "expired_jwt");
                    return;
                }
            } catch (JWTVerificationException ignored) {
                SecurityContextHolder.clearContext();
                if (websocket) {
                    reject(request, response, "invalid_jwt");
                    return;
                }
            }
        }
        filterChain.doFilter(request, response);
    }

    private void reject(HttpServletRequest request, HttpServletResponse response, String reason) throws IOException {
        SecurityContextHolder.clearContext();
        meterRegistry.counter("ws.handshake.rejected.total", "reason", reason).increment();
        logger.warn("WebSocket authentication rejected from " + request.getRemoteAddr() + " (" + reason + ")");
        response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.getWriter().write("{\"status\":401,\"error\":\"Unauthorized\"}");
    }
}
