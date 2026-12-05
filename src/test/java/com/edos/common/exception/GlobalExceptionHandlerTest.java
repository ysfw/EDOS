package com.edos.common.exception;

import com.edos.common.constants.ErrorMessages;
import com.edos.common.dto.ErrorResponse;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.UncategorizedSQLException;

import java.sql.SQLException;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    @Test
    void mapsNotFoundSignalTo404() {
        ResponseEntity<ErrorResponse> res = handler.handleDatabaseSignal(signal("Operator not found"));
        assertEquals(HttpStatus.NOT_FOUND, res.getStatusCode());
        assertNotNull(res.getBody());
        assertEquals("Operator not found", res.getBody().error());
    }

    @Test
    void mapsOwnershipSignalTo403() {
        ResponseEntity<ErrorResponse> res = handler.handleDatabaseSignal(
                signal("Assignment does not belong to this operator")
        );
        assertEquals(HttpStatus.FORBIDDEN, res.getStatusCode());
    }

    @Test
    void mapsValidationSignalTo400() {
        ResponseEntity<ErrorResponse> res = handler.handleDatabaseSignal(
                signal("latitude must be between -90 and 90")
        );
        assertEquals(HttpStatus.BAD_REQUEST, res.getStatusCode());
    }

    @Test
    void mapsStateTransitionSignalTo409() {
        ResponseEntity<ErrorResponse> res = handler.handleDatabaseSignal(
                signal("Invalid incident status transition")
        );
        assertEquals(HttpStatus.CONFLICT, res.getStatusCode());
    }

    @Test
    void masksNonDomainSqlErrorsAs500() {
        var ex = new UncategorizedSQLException(
                "query",
                "CALL sp_dispatch_next()",
                new SQLException("Internal DB detail", "HY000", 1205)
        );
        ResponseEntity<ErrorResponse> res = handler.handleDatabaseSignal(ex);
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, res.getStatusCode());
        assertNotNull(res.getBody());
        assertEquals(ErrorMessages.INTERNAL_ERROR, res.getBody().error());
    }

    private UncategorizedSQLException signal(String message) {
        return new UncategorizedSQLException(
                "procedure",
                "CALL sp_test()",
                new SQLException(message, "45000", 1644)
        );
    }
}
