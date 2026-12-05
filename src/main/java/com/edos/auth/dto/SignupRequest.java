package com.edos.auth.dto;

import com.edos.common.constants.ValidationConstants;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

@Schema(description = "User registration payload")
public record SignupRequest(
        @Schema(example = "Youssef Walid")
        @NotBlank @Size(max = ValidationConstants.MAX_FULL_NAME_LENGTH) String fullName,

        @Schema(example = "youssef@edos.alex.eg")
        @NotBlank @Email @Size(max = ValidationConstants.MAX_EMAIL_LENGTH) String email,

        @Schema(example = "strongPass123", minLength = ValidationConstants.MIN_PASSWORD_LENGTH, maxLength = ValidationConstants.MAX_PASSWORD_LENGTH)
        @NotBlank @Size(min = ValidationConstants.MIN_PASSWORD_LENGTH, max = ValidationConstants.MAX_PASSWORD_LENGTH) String password,

        @Schema(description = "Account role (ADMIN cannot self-register)", allowableValues = {"CITIZEN", "OPERATOR"}, example = "CITIZEN")
        @NotBlank String role
) {}
