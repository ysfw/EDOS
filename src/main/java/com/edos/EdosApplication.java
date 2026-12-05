package com.edos;

import com.edos.common.constants.SecurityConstants;
import io.swagger.v3.oas.annotations.OpenAPIDefinition;
import io.swagger.v3.oas.annotations.enums.SecuritySchemeType;
import io.swagger.v3.oas.annotations.info.Info;
import io.swagger.v3.oas.annotations.security.SecurityScheme;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@EnableScheduling
@SpringBootApplication
@OpenAPIDefinition(info = @Info(
        title = "EDOS API",
        version = "0.1.0",
        description = "Emergency Dispatch Optimization System REST API"
))
@SecurityScheme(
        name = SecurityConstants.BEARER_AUTH_SCHEME,
        type = SecuritySchemeType.HTTP,
        scheme = "bearer",
        bearerFormat = "JWT"
)
public class EdosApplication {
    public static void main(String[] args) {
        SpringApplication.run(EdosApplication.class, args);
    }
}
