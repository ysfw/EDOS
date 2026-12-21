package com.edos.auth.dto;

import com.edos.common.constants.ValidationConstants;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

@Schema(description = "User login payload")
public record LoginRequest(
        @Schema(example = "youssef@edos.alex.eg")
        @NotBlank @Email String email,

        @Schema(example = "strongPass123")
        @NotBlank @Size(max = ValidationConstants.MAX_PASSWORD_LENGTH) String password
) {}
