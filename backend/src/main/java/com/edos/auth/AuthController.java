package com.edos.auth;

import com.edos.auth.dto.AuthResponse;
import com.edos.auth.dto.LoginRequest;
import com.edos.auth.dto.SignupRequest;
import com.edos.common.constants.ApiRoutes;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping(ApiRoutes.AUTH_BASE)
@RequiredArgsConstructor
@Tag(name = "Auth", description = "User registration and JWT authentication")
public class AuthController {

    private final AuthService authService;

    @PostMapping("/signup")
    @ResponseStatus(HttpStatus.CREATED)
    @Operation(summary = "Register a citizen or operator account")
    @ApiResponse(responseCode = "201", description = "Account created and JWT issued")
    @ApiResponse(responseCode = "400", description = "Invalid input or disallowed role")
    @ApiResponse(responseCode = "409", description = "Email already registered")
    public AuthResponse signup(@Valid @RequestBody SignupRequest request) {
        return authService.signup(request);
    }

    @PostMapping("/login")
    @Operation(summary = "Authenticate with email and password")
    @ApiResponse(responseCode = "200", description = "Authenticated and JWT issued")
    @ApiResponse(responseCode = "401", description = "Invalid credentials")
    public AuthResponse login(@Valid @RequestBody LoginRequest request) {
        return authService.login(request);
    }
}
